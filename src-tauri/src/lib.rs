use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize)]
struct LedgerEvent {
    id: String,
    timestamp: DateTime<Utc>,
    kind: String,
    source: String,
    payload: Value,
}

#[derive(Debug, Serialize)]
struct RuntimeStatus {
    ledger_path: String,
    event_count: usize,
    has_openai_key: bool,
    realtime_model: String,
    realtime_voice: String,
}

#[derive(Debug, Deserialize)]
struct AppendEventRequest {
    kind: String,
    source: String,
    payload: Value,
}

#[derive(Debug, Deserialize)]
struct RealtimeSessionRequest {
    instructions: String,
}

#[derive(Debug, Serialize)]
struct RealtimeSessionResponse {
    client_secret: String,
    model: String,
    voice: String,
    expires_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct OpenAiRealtimeSession {
    client_secret: OpenAiClientSecret,
    expires_at: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct OpenAiClientSecret {
    value: String,
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Unable to resolve app data directory: {error}"))?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("Unable to create app data directory: {error}"))?;
    Ok(dir)
}

fn ledger_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("events.jsonl"))
}

fn append_ledger_event(app: &AppHandle, event: &LedgerEvent) -> Result<(), String> {
    let path = ledger_path(app)?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("Unable to open ledger: {error}"))?;
    let line = serde_json::to_string(event)
        .map_err(|error| format!("Unable to serialize ledger event: {error}"))?;
    writeln!(file, "{line}").map_err(|error| format!("Unable to write ledger event: {error}"))
}

fn read_ledger(app: &AppHandle) -> Result<Vec<LedgerEvent>, String> {
    let path = ledger_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }

    let file = OpenOptions::new()
        .read(true)
        .open(&path)
        .map_err(|error| format!("Unable to read ledger: {error}"))?;
    let reader = BufReader::new(file);
    let mut events = Vec::new();

    for line in reader.lines() {
        let line = line.map_err(|error| format!("Unable to read ledger line: {error}"))?;
        if line.trim().is_empty() {
            continue;
        }
        let event = serde_json::from_str::<LedgerEvent>(&line)
            .map_err(|error| format!("Unable to parse ledger line: {error}"))?;
        events.push(event);
    }

    Ok(events)
}

#[tauri::command]
fn append_event(app: AppHandle, request: AppendEventRequest) -> Result<LedgerEvent, String> {
    let event = LedgerEvent {
        id: format!("evt_{}", Uuid::new_v4()),
        timestamp: Utc::now(),
        kind: request.kind,
        source: request.source,
        payload: request.payload,
    };
    append_ledger_event(&app, &event)?;
    Ok(event)
}

#[tauri::command]
fn list_events(app: AppHandle, limit: Option<usize>) -> Result<Vec<LedgerEvent>, String> {
    let mut events = read_ledger(&app)?;
    events.reverse();
    events.truncate(limit.unwrap_or(50));
    Ok(events)
}

#[tauri::command]
fn runtime_status(app: AppHandle) -> Result<RuntimeStatus, String> {
    let events = read_ledger(&app)?;
    let path = ledger_path(&app)?;
    Ok(RuntimeStatus {
        ledger_path: path.display().to_string(),
        event_count: events.len(),
        has_openai_key: std::env::var("OPENAI_API_KEY").is_ok(),
        realtime_model: realtime_model(),
        realtime_voice: realtime_voice(),
    })
}

fn realtime_model() -> String {
    std::env::var("SYNAPSE_REALTIME_MODEL")
        .unwrap_or_else(|_| "gpt-4o-realtime-preview".to_string())
}

fn realtime_voice() -> String {
    std::env::var("SYNAPSE_REALTIME_VOICE").unwrap_or_else(|_| "verse".to_string())
}

#[tauri::command]
async fn create_realtime_session(
    app: AppHandle,
    request: RealtimeSessionRequest,
) -> Result<RealtimeSessionResponse, String> {
    let api_key = std::env::var("OPENAI_API_KEY")
        .map_err(|_| "OPENAI_API_KEY is not set in the Synapse process environment.".to_string())?;
    let model = realtime_model();
    let voice = realtime_voice();

    let body = json!({
        "model": model,
        "voice": voice,
        "modalities": ["text", "audio"],
        "instructions": request.instructions,
        "turn_detection": {
            "type": "semantic_vad",
            "eagerness": "low",
            "create_response": true,
            "interrupt_response": true
        }
    });

    let client = reqwest::Client::new();
    let response = client
        .post("https://api.openai.com/v1/realtime/sessions")
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("Unable to create realtime session: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        let text = response
            .text()
            .await
            .unwrap_or_else(|_| "Unable to read error body".to_string());
        return Err(format!("OpenAI realtime session failed with {status}: {text}"));
    }

    let session = response
        .json::<OpenAiRealtimeSession>()
        .await
        .map_err(|error| format!("Unable to parse realtime session response: {error}"))?;

    append_ledger_event(
        &app,
        &LedgerEvent {
            id: format!("evt_{}", Uuid::new_v4()),
            timestamp: Utc::now(),
            kind: "permission.external_call".to_string(),
            source: "synapse.runtime".to_string(),
            payload: json!({
                "provider": "openai",
                "endpoint": "/v1/realtime/sessions",
                "model": model,
                "voice": voice,
                "purpose": "ephemeral realtime voice session"
            }),
        },
    )?;

    Ok(RealtimeSessionResponse {
        client_secret: session.client_secret.value,
        model,
        voice,
        expires_at: session.expires_at,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            append_event,
            list_events,
            runtime_status,
            create_realtime_session
        ])
        .run(tauri::generate_context!())
        .expect("error while running Synapse");
}
