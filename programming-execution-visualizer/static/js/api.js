// サーバー API の呼び出し。状態を変更する要求には画面に埋め込まれたトークンを付ける。
const token = document.querySelector('meta[name="pev-token"]')?.content || "";

async function request(method, url, body) {
  const opts = { method, headers: { "X-PEV-Token": token } };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    throw new Error("サーバーに接続できません。サーバーが起動しているか確認してください。");
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!res.ok) {
    throw new Error((data && data.error) || `通信エラー (${res.status})`);
  }
  return data;
}

export const api = {
  config: () => request("GET", "/api/config"),
  content: () => request("GET", "/api/content"),
  run: (language, code, stdin) => request("POST", "/api/run", { language, code, stdin }),
  checkExercise: (id, code) => request("POST", `/api/exercises/${encodeURIComponent(id)}/check`, { code }),
  userdata: () => request("GET", "/api/userdata"),
  saveSnippet: (snippet) => request("POST", "/api/snippets", snippet),
  deleteSnippet: (id) => request("DELETE", `/api/snippets/${encodeURIComponent(id)}`),
  progress: (item_id, status, answer) => request("POST", "/api/progress", { item_id, status, answer }),
  resetProgress: () => request("POST", "/api/progress/reset", {}),
  exportData: () => request("GET", "/api/export"),
  importData: (data, mode) => request("POST", "/api/import", { data, mode }),
  backups: () => request("GET", "/api/backups"),
  createBackup: () => request("POST", "/api/backups", {}),
  restoreBackup: (name) => request("POST", `/api/backups/${encodeURIComponent(name)}/restore`, {}),
};
