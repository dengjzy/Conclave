use crate::launch::Launch;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Number, Value};

pub const VERSION: u32 = 3;
pub const RUST_FEATURE: &str = "rust-daemon";

#[derive(Deserialize)]
pub struct Request {
    pub id: Number,
    pub method: String,
    pub params: Value,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    Claude,
    Codex,
    Cursor,
    Opencode,
    Pi,
    Dsh,
    Antigravity,
    Zcode,
    Kimi,
    Gemini,
    Grok,
    Omp,
    Freehand,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRef {
    pub session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Write {
    pub session_id: String,
    pub data: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kill {
    pub session_id: String,
    #[serde(default)]
    pub force: bool,
}

#[derive(Deserialize)]
pub struct Dimensions {
    #[serde(deserialize_with = "positive")]
    pub cols: u64,
    #[serde(deserialize_with = "positive")]
    pub rows: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resize {
    pub session_id: String,
    #[serde(flatten)]
    pub size: Dimensions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawn {
    #[serde(flatten)]
    pub launch: Launch,
    #[serde(flatten)]
    pub size: Dimensions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upgrade {
    #[serde(flatten)]
    pub spawn: Spawn,
    pub upgrade_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AwakeSet {
    pub active: bool,
    #[serde(deserialize_with = "positive")]
    pub lease_ms: u64,
}

pub fn parse<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, String> {
    if !value.is_object() {
        return Err("invalid-params: expected object".into());
    }
    serde_json::from_value(value).map_err(|err| format!("invalid-params: {err}"))
}

pub fn empty(value: Value) -> Result<(), String> {
    if value.is_object() {
        Ok(())
    } else {
        Err("invalid-params: expected object".into())
    }
}

pub fn optional<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub(crate) fn positive<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    let number = Number::deserialize(deserializer)?;
    let value = number.as_f64().unwrap_or(0.0);
    if (1.0..=9_007_199_254_740_991.0).contains(&value) && value.fract() == 0.0 {
        Ok(value as u64)
    } else {
        Err(serde::de::Error::custom("expected positive integer"))
    }
}

pub fn valid_uuid(value: &str) -> bool {
    if value.len() != 36 {
        return false;
    }
    uuid::Uuid::parse_str(value).is_ok_and(|uuid| {
        matches!(uuid.get_version_num(), 1..=8) && uuid.get_variant() == uuid::Variant::RFC4122
            || uuid.is_nil()
            || uuid.is_max()
    })
}

#[cfg(test)]
mod tests {
    use super::Agent;

    #[test]
    fn parses_all_supported_agent_variants_including_freehand() {
        for name in [
            "claude",
            "codex",
            "cursor",
            "opencode",
            "pi",
            "dsh",
            "antigravity",
            "zcode",
            "kimi",
            "gemini",
            "grok",
            "omp",
            "freehand",
        ] {
            let quoted = format!("\"{name}\"");
            let parsed: Agent = serde_json::from_str(&quoted)
                .unwrap_or_else(|err| panic!("failed to parse agent {name}: {err}"));
            assert_eq!(serde_json::to_string(&parsed).unwrap(), quoted);
        }
    }
}
