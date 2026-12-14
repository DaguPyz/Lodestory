// Limit only the copy sent to the model. The project keeps the original result.
use serde_json::{json, Value};

pub(super) fn for_model(result: &Value, limit: usize) -> String {
    let bytes = (limit / 10).saturating_sub(6) * 2;
    let raw = result.to_string();
    if raw.len() <= bytes {
        return raw;
    }
    // Keep a usable cursor for paginated tools, even in old sessions.
    if let Some(page) = smaller_page(result, bytes).or_else(|| smaller_text_page(result, bytes)) {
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

// A text range uses UTF-16 offsets in the editor, while the model budget counts JSON bytes.
fn smaller_text_page(result: &Value, bytes: usize) -> Option<String> {
    let value = result.get("value")?;
    let text = value.get("text")?.as_str()?;
    let start = value.get("start")?.as_u64()?;
    let end = value.get("end")?.as_u64()?;
    if value.get("rangeEnd")?.as_u64()? < end
        || end.checked_sub(start)? != text.encode_utf16().count() as u64
    {
        return None;
    }
    let mut page = result.clone();
    page["truncated"] = json!(true);
    page["value"]["text"] = json!("");
    page["value"]["nextStart"] = json!(end);
    let mut cut = bytes.checked_sub(page.to_string().len())?.min(text.len());
    while cut > 0 {
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        if text[..cut].ends_with('\r') && text[cut..].starts_with('\n') {
            cut -= 1;
        }
        if cut == 0 {
            break;
        }
        let next = start + text[..cut].encode_utf16().count() as u64;
        page["value"]["text"] = json!(&text[..cut]);
        page["value"]["end"] = json!(next);
        page["value"]["nextStart"] = json!(next);
        let encoded = page.to_string();
        if encoded.len() <= bytes {
            return Some(encoded);
        }
        cut = cut.saturating_sub(encoded.len() - bytes).max(cut / 2);
    }
    None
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
