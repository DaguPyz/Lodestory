// Limit only the copy sent to the model. The project keeps the original result.
use serde_json::{json, Value};

pub(super) fn for_model(result: &Value, limit: usize) -> String {
    let bytes = (limit / 10).saturating_sub(6) * 2;
    let raw = result.to_string();
    if raw.len() <= bytes {
        return raw;
    }
    // Keep complete rows and a usable cursor for paginated tools, even in old sessions.
    if let Some(page) = smaller_page(result, bytes) {
        return page;
    }
    // Non-paginated results may contain arbitrarily large strings. Do not return
    // broken JSON or imply a failed operation succeeded (or should be repeated).
    let mut preview = json!({
        "ok": result["ok"], "truncated": true,
        "notice": "Partial results. Narrow the query for details. Do not repeat writes.",
        "preview": ""
    });
    let mut end = bytes
        .saturating_sub(preview.to_string().len())
        .min(raw.len());
    loop {
        while !raw.is_char_boundary(end) {
            end -= 1;
        }
        preview["preview"] = Value::String(raw[..end].to_owned());
        let encoded = preview.to_string();
        if encoded.len() <= bytes || end == 0 {
            return encoded;
        }
        end = end.saturating_sub(encoded.len() - bytes);
    }
}

fn smaller_page(result: &Value, bytes: usize) -> Option<String> {
    let value = result.get("value")?.as_object()?;
    let total = value.get("total")?.as_u64()?;
    let end = match value.get("nextStart")? {
        Value::Null => total,
        next => next.as_u64()?,
    };
    let (key, rows) = value.iter().find_map(|(k, v)| {
        let list = v.as_array()?;
        list.first()?.is_object().then_some((k, list))
    })?;
    let start = end.checked_sub(rows.len() as u64)?;
    let mut page = result.clone();
    page["truncated"] = Value::Bool(true);
    let mut kept = Vec::new();
    page["value"][key] = json!([]);
    page["value"]["nextStart"] = json!(end);
    let mut remaining = bytes.checked_sub(page.to_string().len())?;
    for item in rows {
        let size = item.to_string().len() + usize::from(!kept.is_empty());
        if size > remaining {
            break;
        }
        remaining -= size;
        kept.push(item);
    }
    if kept.is_empty() {
        return None;
    }
    page["value"]["nextStart"] = json!(start + kept.len() as u64);
    page["value"][key] = json!(kept);
    Some(page.to_string())
}
