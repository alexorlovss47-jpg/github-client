//! Точка входа github-client: запуск Tauri-приложения.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    github_client_lib::run();
}
