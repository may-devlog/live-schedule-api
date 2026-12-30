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

// 親子関係を知らない古いアプリは、名前の変更や削除のあとも、サーバーが直す前の親とグループ名を持ち続ける
// その一覧（previous）に残る規則に合わない値と、その影響を受ける値だけを、保存済みの値に置き換える
// 他の値は、別の端末での変更を見つけられるようそのまま残す。画面が変えた値も残す
// renamedは、同時に名前を変える選択肢の変更前と変更後の名前
pub fn restore_saved(options: &mut [Value], previous: &mut [Value], saved: &[Value], renamed: Option<(&str, &str)>) {
    fn label_of(option: &Value) -> &str {
        option["label"].as_str().unwrap_or_default()
    }
    fn find<'a>(list: &'a [Value], label: &str) -> Option<&'a Value> {
        list.iter().find(|o| label_of(o) == label)
    }
    let before = previous.to_vec();
    let mut expected = before.clone();
    normalize(&mut expected);
    let removed = |key: &str| -> HashSet<&str> {
        before.iter().zip(&expected).filter(|(a, b)| text(a, key) != text(b, key)).map(|(a, _)| label_of(a)).collect()
    };
    // 保存済みの一覧で、画面が持つ親の下に置けるか
    let fits = |option: &Value| {
        let mut list = saved.to_vec();
        for item in list.iter_mut().filter(|o| label_of(o) == label_of(option)) {
            item["parent"] = option["parent"].clone();
        }
        normalize(&mut list);
        find(&list, label_of(option)).is_some_and(|o| text(o, "parent").is_some())
    };
    // 親が外れる選択肢。その下にある選択肢は、統合で上下が入れ替わるなどして、サーバーが親を変えた場合だけ含める
    // 今も同じ親の下に置けるなら、親が違うのは別の端末での変更なので、含めない
    let mut parents = removed("parent");
    let below = before.iter().filter(|o| text(o, "parent").is_some_and(|p| parents.contains(p)) && !fits(o)).map(label_of);
    let below: Vec<&str> = below.collect();
    parents.extend(below);
    // 子がいるかどうかで残るかが決まるため、子の親が変わる選択肢も含める
    let mut names = removed("groupName");
    names.extend(before.iter().filter(|o| parents.contains(label_of(o))).filter_map(|o| text(o, "parent")));

    let restore = |option: &mut Value, label: &str| {
        let (Some(screen), Some(known)) = (find(&before, label), find(saved, label)) else { return };
        for (key, labels) in [("parent", &parents), ("groupName", &names)] {
            if labels.contains(label) && text(option, key) == text(screen, key) {
                option[key] = known[key].clone();
            }
        }
    };
    for option in options {
        let label = label_of(option).to_string();
        match renamed {
            // 変更後の名前が一覧に無ければ、変更前の名前の選択肢にあたる
            Some((from, to)) if label == to && find(&before, to).is_none() => restore(option, from),
            _ => restore(option, &label),
        }
    }
    for option in previous {
        let label = label_of(option).to_string();
        restore(option, &label);
    }
}

// 親の名前を変えたとき、子の参照も合わせる（画面が合わせていれば何もしない）
// 自身の下にある選択肢にまとめた場合は、まとめる先を自身のいた位置へ引き上げる
pub fn rename(options: &mut [Value], previous: &[Value], from: &str, to: &str) {
    let parent_in = |list: &[Value], label: &str| {
        list.iter().find(|o| o["label"].as_str() == Some(label)).and_then(|o| Some(text(o, "parent")?.to_string()))
    };
    let mut ancestor = parent_in(options, to);
    for _ in 1..=MAX_DEPTH {
        ancestor = ancestor.and_then(|label| if label == from { Some(label) } else { parent_in(options, &label) });
    }
    let is_lifted = ancestor.as_deref() == Some(from);
    for option in options {
        if is_lifted && option["label"].as_str() == Some(to) {
            option["parent"] = Value::from(parent_in(previous, from));
        } else if text(option, "parent") == Some(from) {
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

    #[test]
    fn lifts_the_target_when_merged_into_a_descendant() {
        // 古いアプリは、消えた親への参照を残したまま送ってくる
        let previous = json!([{"label":"P"},{"label":"A","parent":"P"},{"label":"B","parent":"A"}]);
        let mut options = json!([{"label":"P"},{"label":"B","parent":"A"}]);
        rename(options.as_array_mut().unwrap(), previous.as_array().unwrap(), "A", "B");
        assert_eq!(normalized(options), json!([{"label":"P"},{"label":"B","parent":"P"}]));

        let previous = json!([{"label":"A"},{"label":"B","parent":"A"},{"label":"C","parent":"B"}]);
        for (to, sent, expected) in [
            ("B", json!([{"label":"B","parent":"A"},{"label":"C","parent":"B"}]), json!([{"label":"B"},{"label":"C","parent":"B"}])),
            ("C", json!([{"label":"B","parent":"A"},{"label":"C","parent":"B"}]), json!([{"label":"B","parent":"C"},{"label":"C"}])),
        ] {
            // 今のアプリが直してから送った場合も、結果は変わらない
            for mut options in [sent, expected.clone()] {
                rename(options.as_array_mut().unwrap(), previous.as_array().unwrap(), "A", to);
                assert_eq!(normalized(options), expected);
            }
        }
    }
}
