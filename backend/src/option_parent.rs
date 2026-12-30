// 出演者の選択肢の親子関係（グループ）。選択肢のJSONに、親の名前をparent、
// 子を持つ選択肢のグループ名（自身の名前と違う場合だけ）をgroupNameとして保存する
// 階層は親・子・孫の3段まで。画面側のutils/option-parent.tsと同じ規則にすること

use std::collections::{HashMap, HashSet};

use serde_json::Value;

const MAX_DEPTH: usize = 2; // 親を0としたときの、孫の深さ
const KEYS: [&str; 2] = ["parent", "groupName"];

fn text<'a>(option: &'a Value, key: &str) -> Option<&'a str> {
    option[key].as_str().filter(|v| !v.trim().is_empty())
}

pub fn is_same(a: &Value, b: &Value) -> bool {
    KEYS.iter().all(|key| text(a, key) == text(b, key))
}

// 一覧に無い親、循環、4段目以降を指すparentと、子がいない選択肢などの不要なgroupNameを外す
pub fn normalize(options: &mut [Value]) {
    let labels: HashSet<String> = options.iter().filter_map(|o| Some(o["label"].as_str()?.to_string())).collect();
    let parents: HashMap<String, String> = options
        .iter()
        .filter_map(|o| Some((o["label"].as_str()?.to_string(), text(o, "parent")?.to_string())))
        .filter(|(_, parent)| labels.contains(parent))
        .collect();
    let is_valid = |label: &str| {
        let mut current = label;
        let mut depth = 0;
        while let Some(parent) = parents.get(current) {
            depth += 1;
            if depth > MAX_DEPTH {
                return false;
            }
            current = parent;
        }
        depth > 0
    };
    let valid: HashSet<&String> = parents.keys().filter(|label| is_valid(label)).collect();
    let with_children: HashSet<&String> = valid.iter().map(|label| &parents[*label]).collect();
    for option in options {
        let label = option["label"].as_str().unwrap_or_default().to_string();
        let keeps_name = with_children.contains(&label) && text(option, "groupName").is_some_and(|n| n != label);
        if let Some(object) = option.as_object_mut() {
            if !valid.contains(&label) {
                object.remove("parent");
            }
            if !keeps_name {
                object.remove("groupName");
            }
        }
    }
}

// 親子関係を知らない古いアプリが保存しても関係が消えないよう、保存済みの同じ名前の選択肢から補う
pub fn keep_saved(options: &mut [Value], saved: &[Value]) {
    for option in options {
        let Some(known) = saved.iter().find(|s| s["label"].is_string() && s["label"] == option["label"]) else {
            continue;
        };
        for key in KEYS {
            if let (true, Some(value), Some(object)) = (option[key].is_null(), text(known, key), option.as_object_mut()) {
                object.insert(key.to_string(), Value::from(value));
            }
        }
    }
}

// 親の名前を変えたとき、子の参照も合わせる（画面が合わせていれば何もしない）
pub fn rename(options: &mut [Value], from: &str, to: &str) {
    for option in options {
        if text(option, "parent") == Some(from) {
            option["parent"] = Value::from(to);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn normalized(mut options: Value) -> Value {
        normalize(options.as_array_mut().unwrap());
        options
    }

    #[test]
    fn keeps_only_three_levels() {
        let valid = json!([{"label":"孫","parent":"子"},{"label":"子","parent":"親"},{"label":"親"}]);
        assert_eq!(normalized(valid.clone()), valid);
        // 親が無い・自分自身・空文字・循環している場合は外す
        assert_eq!(
            normalized(json!([{"label":"A","parent":"無い"},{"label":"B","parent":"B"},{"label":"C","parent":""},
                {"label":"D","parent":"E"},{"label":"E","parent":"D"}])),
            json!([{"label":"A"},{"label":"B"},{"label":"C"},{"label":"D"},{"label":"E"}])
        );
        // 4段目は外し、3段目までは残す
        assert_eq!(
            normalized(json!([{"label":"4","parent":"3"},{"label":"3","parent":"2"},{"label":"2","parent":"1"},{"label":"1"}])),
            json!([{"label":"4"},{"label":"3","parent":"2"},{"label":"2","parent":"1"},{"label":"1"}])
        );
    }

    #[test]
    fn keeps_group_names_only_where_they_are_used() {
        assert_eq!(
            normalized(json!([{"label":"P","groupName":"G"},{"label":"C","parent":"P","groupName":"X"},
                {"label":"Q","groupName":"Q"},{"label":"D","parent":"Q"},{"label":"R","groupName":" "},{"label":"E","parent":"R"}])),
            json!([{"label":"P","groupName":"G"},{"label":"C","parent":"P"},
                {"label":"Q"},{"label":"D","parent":"Q"},{"label":"R"},{"label":"E","parent":"R"}])
        );
    }
}
