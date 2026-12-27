//! github-client — десктопный GitHub-клиент (проект 6 серии).
//!
//! Логика и названия моделей/функций переиспользованы из gh-skel (CLI-скелет):
//! - API — прямой HTTP через reqwest (без octocrab)
//! - git-операции — через системный git, GIT_TERMINAL_PROMPT=0
//! - токен: GITHUB_TOKEN → `gh auth token`
//! - все ошибки — строки на русском, без panic

use serde::Deserialize;

const API: &str = "https://api.github.com";

// ---------------------------------------------------------------------------
// Модели GitHub API (из gh-skel)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize, serde::Serialize)]
pub struct Repo {
    pub full_name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub stargazers_count: u64,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub private: bool,
}

/// Pull request: номер, заголовок, автор, состояние, ветки, draft, mergeable.
#[derive(Debug, Deserialize, serde::Serialize)]
pub struct Pull {
    pub number: u64,
    pub title: String,
    pub html_url: String,
    pub state: String,
    #[serde(default)]
    pub draft: bool,
    pub comments: u64,
    pub updated_at: String,
    #[serde(default)]
    pub mergeable: Option<bool>,
    pub user: User,
    pub base: BranchRef,
    pub head: BranchRef,
}

/// Issue: номер, заголовок, автор, состояние, комментарии, дата.
#[derive(Debug, Deserialize, serde::Serialize)]
pub struct Issue {
    pub number: u64,
    pub title: String,
    pub html_url: String,
    pub state: String,
    pub comments: u64,
    pub updated_at: String,
    pub user: User,
}

#[derive(Debug, Deserialize, serde::Serialize)]
pub struct User {
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
}

/// Ссылка на ветку внутри PR (base/head).
#[derive(Debug, Deserialize, serde::Serialize)]
pub struct BranchRef {
    #[serde(rename = "ref")]
    pub ref_name: String,
}

/// Файл из диффа PR (эндпоинт /pulls/{n}/files).
#[derive(Debug, Deserialize, serde::Serialize)]
pub struct DiffFile {
    pub filename: String,
    #[serde(default)]
    pub previous_filename: Option<String>,
    pub status: String,
    pub additions: i64,
    pub deletions: i64,
    pub changes: i64,
    #[serde(default)]
    pub patch: Option<String>,
}

// ---------------------------------------------------------------------------
// Токен и HTTP-клиент (из gh-skel)
// ---------------------------------------------------------------------------

/// Токен из окружения или из gh CLI.
fn token() -> Option<String> {
    if let Ok(t) = std::env::var("GITHUB_TOKEN") {
        let t = t.trim().to_string();
        if !t.is_empty() {
            return Some(t);
        }
    }
    let out = std::process::Command::new("gh")
        .args(["auth", "token"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let t = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if t.is_empty() { None } else { Some(t) }
}

fn client() -> reqwest::Client {
    let mut headers = reqwest::header::HeaderMap::new();
    // обязательные заголовки GitHub API
    headers.insert(
        reqwest::header::ACCEPT,
        "application/vnd.github+json".parse().expect("валидный заголовок"),
    );
    headers.insert(
        "X-GitHub-Api-Version",
        "2022-11-28".parse().expect("валидный заголовок"),
    );
    if let Some(t) = token() {
        headers.insert(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {t}").parse().expect("валидный заголовок"),
        );
    }
    reqwest::Client::builder()
        .user_agent("github-client/0.1")
        .timeout(std::time::Duration::from_secs(25))
        .default_headers(headers)
        .build()
        .expect("клиент")
}

/// GET с обязательными заголовками GitHub; при ошибке — код + тело ответа.
async fn get_json(url: &str) -> Result<String, String> {
    let resp = client()
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Сетевая ошибка (проверьте соединение): {e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("GitHub API вернул {status}: {}", truncate(&body, 300)));
    }
    Ok(body)
}

/// Обрезка длинного текста для сообщений об ошибках.
fn truncate(s: &str, max_chars: usize) -> String {
    let t = s.trim();
    let mut out: String = t.chars().take(max_chars).collect();
    if t.chars().count() > max_chars {
        out.push('…');
    }
    out
}

/// Разбор owner/repo (из gh-skel). Фронтенд передаёт owner и repo раздельно,
/// поэтому в командах не используется — оставлена как утилита (покрыта тестом).
#[allow(dead_code)]
fn parse_owner_repo(s: &str) -> Result<(String, String), String> {
    let (owner, repo) = s
        .split_once('/')
        .ok_or_else(|| format!("ожидается формат owner/repo, получено: «{s}»"))?;
    if owner.is_empty() || repo.is_empty() {
        return Err(format!("пустой owner или repo в «{s}»"));
    }
    Ok((owner.to_string(), repo.to_string()))
}

// ---------------------------------------------------------------------------
// Команды Tauri
// ---------------------------------------------------------------------------

/// Мои репозитории, отсортированные по дате обновления.
#[tauri::command]
async fn list_repos() -> Result<Vec<Repo>, String> {
    let url = format!("{API}/user/repos?sort=updated&per_page=50");
    let body = get_json(&url).await?;
    serde_json::from_str(&body).map_err(|e| format!("Не удалось разобрать ответ: {e}"))
}

/// Pull request'ы репозитория (по умолчанию open, как в gh-skel).
#[tauri::command]
async fn list_pulls(owner: String, repo: String) -> Result<Vec<Pull>, String> {
    let url = format!("{API}/repos/{owner}/{repo}/pulls?state=all&per_page=30");
    let body = get_json(&url).await?;
    serde_json::from_str(&body).map_err(|e| format!("Не удалось разобрать ответ: {e}"))
}

/// Issues репозитория (state=all — чтобы видеть и закрытые).
#[tauri::command]
async fn list_issues(owner: String, repo: String) -> Result<Vec<Issue>, String> {
    let url = format!("{API}/repos/{owner}/{repo}/issues?state=all&per_page=30");
    let body = get_json(&url).await?;
    serde_json::from_str(&body).map_err(|e| format!("Не удалось разобрать ответ: {e}"))
}

/// Текущий пользователь (GET /user).
#[tauri::command]
async fn whoami() -> Result<User, String> {
    let url = format!("{API}/user");
    let body = get_json(&url).await?;
    serde_json::from_str(&body).map_err(|e| format!("Не удалось разобрать ответ: {e}"))
}

/// Сетевые git-операции — через системный git (паттерн rgitui/gh-skel).
#[tauri::command]
async fn run_git(args: Vec<String>) -> Result<String, String> {
    // spawn_blocking — процесс git не блокирует async-рантайм
    tokio::task::spawn_blocking(move || {
        let mut cmd = std::process::Command::new("git");
        cmd.args(&args);
        cmd.env("GIT_TERMINAL_PROMPT", "0"); // не спрашивать пароль
        let out = cmd.output().map_err(|e| format!("git не запустился: {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                format!("git завершился с ошибкой ({})", out.status)
            } else {
                err
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    })
    .await
    .map_err(|e| format!("Сбой задачи: {e}"))?
}

/// Файлы диффа PR: /repos/{owner}/{repo}/pulls/{n}/files.
#[tauri::command]
async fn diff_files(owner: String, repo: String, pull_number: u64) -> Result<Vec<DiffFile>, String> {
    let url = format!("{API}/repos/{owner}/{repo}/pulls/{pull_number}/files?per_page=50");
    let body = get_json(&url).await?;
    serde_json::from_str(&body).map_err(|e| format!("Не удалось разобрать ответ: {e}"))
}

// ---------------------------------------------------------------------------
// Точка входа
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            list_repos,
            list_pulls,
            list_issues,
            whoami,
            run_git,
            diff_files
        ])
        .run(tauri::generate_context!())
        .expect("ошибка запуска приложения");
}

// ---------------------------------------------------------------------------
// Тесты — только чистые функции
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owner_repo_ok() {
        assert_eq!(
            parse_owner_repo("octocat/hello-world"),
            Ok(("octocat".into(), "hello-world".into()))
        );
    }

    #[test]
    fn owner_repo_errors() {
        assert!(parse_owner_repo("no-slash").is_err());
        assert!(parse_owner_repo("/repo").is_err());
        assert!(parse_owner_repo("owner/").is_err());
    }

    #[test]
    fn truncate_short_and_long() {
        assert_eq!(truncate("hello", 10), "hello");
        let long = "x".repeat(500);
        let t = truncate(&long, 300);
        assert!(t.ends_with('…'));
    }

    #[test]
    fn diff_file_parses() {
        let f: DiffFile = serde_json::from_str(
            r#"{"filename":"a.rs","status":"modified","additions":3,"deletions":1,"changes":4}"#,
        )
        .expect("валидный json");
        assert_eq!(f.changes, 4);
        assert!(f.patch.is_none());
    }

    #[test]
    fn repo_parses_minimal() {
        let r: Repo = serde_json::from_str(
            r#"{"full_name":"me/proj","stargazers_count":3,"private":true}"#,
        )
        .expect("валидный json");
        assert!(r.private);
        assert!(r.language.is_none());
    }
}
