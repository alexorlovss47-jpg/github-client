import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./App.css";

// ——— Модели, зеркалят Rust-структуры в src-tauri/src/lib.rs ———

interface User {
  login: string;
  name?: string | null;
  email?: string | null;
}

interface Repo {
  full_name: string;
  description?: string | null;
  stargazers_count: number;
  language?: string | null;
  private: boolean;
}

interface Pull {
  number: number;
  title: string;
  html_url: string;
  state: string;
  draft: boolean;
  comments: number;
  updated_at: string;
  mergeable?: boolean | null;
  user: User;
  base: { ref_name: string };
  head: { ref_name: string };
}

interface Issue {
  number: number;
  title: string;
  html_url: string;
  state: string;
  comments: number;
  updated_at: string;
  user: User;
}

interface DiffFile {
  filename: string;
  previous_filename?: string | null;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string | null;
}

/** Вкладка внутри выбранного репозитория: PR или Issues */
type Tab = "pulls" | "issues";

/** «owner/repo» → [owner, repo] */
function splitRepo(full: string): [string, string] | null {
  const i = full.indexOf("/");
  if (i <= 0 || i === full.length - 1) return null;
  return [full.slice(0, i), full.slice(i + 1)];
}

/** Дата в человекочитаемом виде */
function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function App() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [reposErr, setReposErr] = useState("");
  const [reposLoading, setReposLoading] = useState(false);
  const [filter, setFilter] = useState("");

  const [selected, setSelected] = useState<string | null>(null); // "owner/repo"
  const [tab, setTab] = useState<Tab>("pulls");
  const [items, setItems] = useState<(Pull | Issue)[]>([]);
  const [itemsErr, setItemsErr] = useState("");
  const [itemsLoading, setItemsLoading] = useState(false);

  const [openedPull, setOpenedPull] = useState<Pull | null>(null);
  const [diff, setDiff] = useState<DiffFile[]>([]);
  const [diffErr, setDiffErr] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);

  const [me, setMe] = useState<User | null>(null);

  // ——— Загрузка данных ———

  async function loadRepos() {
    setReposLoading(true);
    setReposErr("");
    try {
      setRepos(await invoke<Repo[]>("list_repos"));
    } catch (e) {
      setReposErr(String(e));
      setRepos([]);
    } finally {
      setReposLoading(false);
    }
  }

  async function loadItems(full: string, t: Tab) {
    const parts = splitRepo(full);
    if (!parts) return;
    setItemsLoading(true);
    setItemsErr("");
    setOpenedPull(null);
    try {
      const res = await invoke<(Pull | Issue)[]>(t === "pulls" ? "list_pulls" : "list_issues", {
        owner: parts[0],
        repo: parts[1],
      });
      setItems(res);
    } catch (e) {
      setItemsErr(String(e));
      setItems([]);
    } finally {
      setItemsLoading(false);
    }
  }

  async function loadDiff(p: Pull, full: string) {
    const parts = splitRepo(full);
    if (!parts) return;
    setDiffLoading(true);
    setDiffErr("");
    try {
      setDiff(await invoke<DiffFile[]>("diff_files", { owner: parts[0], repo: parts[1], pullNumber: p.number }));
    } catch (e) {
      setDiffErr(String(e));
      setDiff([]);
    } finally {
      setDiffLoading(false);
    }
  }

  // при старте — репозитории и текущий пользователь
  useEffect(() => {
    loadRepos();
    invoke<User>("whoami").then(setMe).catch(() => setMe(null));
  }, []);

  function pickRepo(full: string) {
    setSelected(full);
    setOpenedPull(null);
    loadItems(full, tab);
  }

  function switchTab(t: Tab) {
    setTab(t);
    if (selected) loadItems(selected, t);
  }

  function refresh() {
    loadRepos();
    invoke<User>("whoami").then(setMe).catch(() => setMe(null));
    if (selected) loadItems(selected, tab);
    if (openedPull && selected) loadDiff(openedPull, selected);
  }

  function openPull(p: Pull) {
    if (!selected) return;
    setOpenedPull(p);
    loadDiff(p, selected);
  }

  const filtered = repos.filter((r) =>
    (r.full_name + " " + (r.description ?? "")).toLowerCase().includes(filter.toLowerCase()),
  );

  // ——— Рендер ———

  return (
    <div className="app">
      {/* ——— Сайдбар: поиск + список репозиториев ——— */}
      <aside className="sidebar">
        <div className="side-logo">🐙 github-client</div>
        <div className="side-user" title={me ? `${me.login} · ${me.name ?? ""}` : ""}>
          {me ? `👤 ${me.login}` : "👤 не авторизован"}
        </div>
        <input
          className="repo-filter"
          placeholder="Поиск репозиториев..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <nav className="repo-list">
          {reposLoading && <div className="pane-note">Загрузка репозиториев...</div>}
          {!reposLoading && reposErr && (
            <div className="pane-note err">
              {reposErr}
              <button onClick={loadRepos}>Повторить</button>
            </div>
          )}
          {!reposLoading && !reposErr && filtered.length === 0 && (
            <div className="pane-note">{repos.length === 0 ? "Репозиториев нет" : "Ничего не найдено"}</div>
          )}
          {filtered.map((r) => {
            const [owner, name] = splitRepo(r.full_name) ?? [r.full_name, ""];
            return (
              <button
                key={r.full_name}
                className={"repo-item" + (selected === r.full_name ? " active" : "")}
                onClick={() => pickRepo(r.full_name)}
                title={r.description ?? r.full_name}
              >
                <span className="repo-name">
                  {r.private && <span className="lock">🔒 </span>}
                  <b>{owner}/</b>
                  {name}
                </span>
                <span className="repo-meta">
                  {r.language ? `${r.language} · ` : ""}★{r.stargazers_count}
                </span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* ——— Основная область ——— */}
      <div className="col">
        <header>
          <b>{selected ? selected : "Выберите репозиторий"}</b>
          {selected && (
            <div className="tab-switch">
              <button className={tab === "pulls" ? "active" : ""} onClick={() => switchTab("pulls")}>
                Pull Requests
              </button>
              <button className={tab === "issues" ? "active" : ""} onClick={() => switchTab("issues")}>
                Issues
              </button>
            </div>
          )}
          <button className="refresh-btn" onClick={refresh} title="Обновить данные">
            ⟳ Refresh
          </button>
        </header>

        <main className="content">
          {/* карточка PR с файлами диффа */}
          {openedPull ? (
            <div className="pr-card">
              <button className="back-btn" onClick={() => setOpenedPull(null)}>
                ← Назад к списку
              </button>
              <h3>
                #{openedPull.number} {openedPull.title}
              </h3>
              <div className="pr-sub">
                <span className={"badge " + openedPull.state}>{openedPull.state}</span>
                {openedPull.draft && <span className="badge draft">draft</span>}
                <span>
                  {openedPull.head.ref_name} → {openedPull.base.ref_name}
                </span>
                <span>{openedPull.user.login}</span>
                <span>{fmtDate(openedPull.updated_at)}</span>
                <button className="link-btn" onClick={() => openUrl(openedPull.html_url)}>
                  Открыть на GitHub ↗
                </button>
              </div>

              {diffLoading && <div className="pane-note">Загрузка файлов диффа...</div>}
              {diffErr && <div className="pane-note err">{diffErr}</div>}
              {!diffLoading && !diffErr && diff.length === 0 && <div className="pane-note">Файлов в диффе нет</div>}

              {diff.map((f) => (
                <div key={f.filename} className="diff-file">
                  <div className="diff-head">
                    <b>{f.filename}</b>
                    {f.previous_filename && <span className="diff-renamed"> (было {f.previous_filename})</span>}
                    <span className="diff-stats">
                      <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
                    </span>
                    <span className="badge status">{f.status}</span>
                  </div>
                  {f.patch ? (
                    <pre className="diff-patch">
                      {f.patch.split("\n").map((line, i) => (
                        <div
                          key={i}
                          className={
                            line.startsWith("+")
                              ? "line add"
                              : line.startsWith("-")
                                ? "line del"
                                : line.startsWith("@@")
                                  ? "line hunk"
                                  : "line"
                          }
                        >
                          {line}
                        </div>
                      ))}
                    </pre>
                  ) : (
                    <div className="pane-note">Патч недоступен (файл слишком большой или бинарный)</div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <>
              {!selected && (
                <div className="empty">
                  Выберите репозиторий слева 👈
                  <br />
                  <small>Список PR и issues откроется здесь</small>
                </div>
              )}
              {selected && itemsLoading && <div className="pane-note">Загрузка {tab === "pulls" ? "pull request'ов" : "issues"}...</div>}
              {selected && itemsErr && <div className="pane-note err">{itemsErr}</div>}
              {selected && !itemsLoading && !itemsErr && items.length === 0 && (
                <div className="empty">
                  {tab === "pulls" ? "Pull request'ов нет" : "Issues нет"}
                  <br />
                  <small>или они не загрузились — попробуйте Refresh</small>
                </div>
              )}
              {selected &&
                !openedPull &&
                items.map((it) =>
                  tab === "pulls" ? (
                    <PullRow key={it.html_url} p={it as Pull} onOpen={openPull} />
                  ) : (
                    <IssueRow key={it.html_url} i={it as Issue} />
                  ),
                )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

/** Строка PR в списке; клик — карточка с диффом. */
function PullRow({ p, onOpen }: { p: Pull; onOpen: (p: Pull) => void }) {
  return (
    <div className="row" onClick={() => onOpen(p)} title={p.html_url}>
      <span className={"badge " + p.state}>{p.state}</span>
      {p.draft && <span className="badge draft">draft</span>}
      <span className="row-title">
        #{p.number} {p.title}
      </span>
      <span className="row-meta">
        {p.head.ref_name}→{p.base.ref_name} · {p.user.login} · 💬{p.comments} · {fmtDate(p.updated_at)}
      </span>
    </div>
  );
}

/** Строка issue в списке; клик — открываем на GitHub. */
function IssueRow({ i }: { i: Issue }) {
  return (
    <div className="row" onClick={() => openUrl(i.html_url)} title={i.html_url}>
      <span className={"badge " + i.state}>{i.state}</span>
      <span className="row-title">
        #{i.number} {i.title}
      </span>
      <span className="row-meta">
        {i.user.login} · 💬{i.comments} · {fmtDate(i.updated_at)}
      </span>
    </div>
  );
}

export default App;
