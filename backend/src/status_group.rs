// ステータスの選択肢を分ける4つの枠（保留・予約済み・終了・キャンセル）の判定
// 枠は選択肢のJSONのgroupに保存する。groupが無い選択肢は名前から判断するため、既存データの移行は不要
// 「キャンセル」の枠の選択肢を使っているライブは一覧から隠し、宿泊は期限の通知を止める

use serde_json::Value;

const GROUPS: [&str; 4] = ["pending", "booked", "done", "canceled"];
const CANCELED_LABEL: &str = "Canceled";

// 枠が保存されていれば、キャンセルの枠かどうかを返す
fn saved_canceled(option: &Value) -> Option<bool> {
    let group = option["group"].as_str().filter(|g| GROUPS.contains(g))?;
    Some(group == "canceled")
}

// ステータスがキャンセルの枠の選択肢か。options_jsonには持ち主の選択肢の一覧を渡す
// 名前の変更と行き違って誤判定しないよう、statusと同じSQLで取得した一覧を使うこと
pub fn is_canceled(status: &str, options_json: Option<&str>) -> bool {
    let options: Vec<Value> = options_json
        .and_then(|json| serde_json::from_str(json).ok())
        .unwrap_or_default();
    let by_name = status.trim() == CANCELED_LABEL;
    // 空白だけが違う選択肢があり得るため、完全に一致するものがあれば（枠が無くても）それだけを見る
    let mut matched: Vec<&Value> = options.iter().filter(|o| o["label"].as_str() == Some(status)).collect();
    if matched.is_empty() {
        matched = options
            .iter()
            .filter(|o| o["label"].as_str().is_some_and(|l| l.trim() == status.trim()))
            .collect();
    }
    if matched.is_empty() {
        return by_name;
    }
    // 候補の枠が割れていれば、誤って隠さないようキャンセルとしない。画面（isCanceledLabel）と
    // 一覧の並び順が違っても結果が揃うよう、順番に依存しない判定にしている
    matched.into_iter().all(|o| saved_canceled(o).unwrap_or(by_name))
}

// 枠を知らない古いアプリが選択肢を保存しても枠が消えないよう、保存済みの同じ名前の選択肢から補う
pub fn keep_saved_groups(options: &mut [Value], saved: &[Value]) {
    for option in options {
        if saved_canceled(option).is_some() {
            continue;
        }
        let group = saved
            .iter()
            .find(|s| s["label"].is_string() && s["label"] == option["label"] && saved_canceled(s).is_some())
            .map(|s| s["group"].clone());
        if let (Some(group), Some(object)) = (group, option.as_object_mut()) {
            object.insert("group".to_string(), group);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn judges_by_saved_group_and_falls_back_to_name() {
        let saved = Some(r#"[{"label":" 中止 ","group":"canceled"},{"label":"Canceled","group":"booked"},{"label":"行く"}]"#);
        assert!(is_canceled("中止", saved));
        assert!(!is_canceled("Canceled", saved));
        assert!(!is_canceled("行く", saved));
        // 枠の無い旧形式・未保存・壊れたJSONは名前で判断する
        for json in [Some(r#"[{"label":"中止"},{"label":"Canceled"}]"#), None, Some("broken")] {
            assert!(is_canceled("Canceled", json));
            assert!(!is_canceled("中止", json));
        }
    }

    #[test]
    fn prefers_exact_label_over_trimmed_one() {
        let saved = Some(r#"[{"label":"中止","group":"canceled"},{"label":" 中止 ","group":"booked"}]"#);
        assert!(!is_canceled(" 中止 ", saved));
        assert!(is_canceled("中止", saved));
        // 完全に一致するものが無ければ、空白を除いて一致するものを見る
        assert!(is_canceled("中止　", Some(r#"[{"label":"中止","group":"canceled"}]"#)));
        // 完全に一致する選択肢に枠が無ければ、別の選択肢の枠ではなく名前で判断する
        let saved = Some(r#"[{"label":" 中止 ","group":"canceled"},{"label":"中止"}]"#);
        assert!(!is_canceled("中止", saved));
        // 完全に一致するものが無く候補の枠が割れていれば、並び順によらずキャンセルとしない
        let (a, b) = (json!({"label":" 中止 ","group":"canceled"}), json!({"label":"中止 ","group":"booked"}));
        for list in [json!([a, b]), json!([b, a])] {
            assert!(!is_canceled("中止", Some(&list.to_string())));
            assert!(is_canceled(" 中止 ", Some(&list.to_string())));
        }
    }

    #[test]
    fn keeps_groups_dropped_by_old_apps() {
        let saved = [json!({"label":"中止","group":"canceled"}), json!({"label":"Keep"})];
        let mut options = vec![json!({"label":"中止"}), json!({"label":"Keep"}), json!({"label":"新規"})];
        keep_saved_groups(&mut options, &saved);
        assert_eq!(options, vec![json!({"label":"中止","group":"canceled"}), json!({"label":"Keep"}), json!({"label":"新規"})]);

        let mut moved = vec![json!({"label":"中止","group":"done"})];
        keep_saved_groups(&mut moved, &saved);
        assert_eq!(moved[0]["group"], "done");
    }
}
