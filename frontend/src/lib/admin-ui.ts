// Browser-side helpers shared by the admin pages: toasts, confirm/password dialogs,
// and automatic "busy" state on whatever button triggered a request.

// ---- toasts (fixed top-right, visible wherever you have scrolled to) ----
function toastHost(): HTMLElement {
  let host = document.getElementById("toast-host");
  if (!host) {
    host = document.createElement("div");
    host.id = "toast-host";
    host.setAttribute("role", "status");
    host.setAttribute("aria-live", "polite");
    document.body.appendChild(host);
  }
  return host;
}

// Escape text for use inside innerHTML templates.
export function escHtml(str: unknown): string {
  return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

export function showStatus(msg: string, isError = false) {
  const t = document.createElement("div");
  t.className = "toast " + (isError ? "toast-error" : "toast-success");
  t.textContent = msg;
  t.onclick = () => t.remove();
  toastHost().appendChild(t);
  setTimeout(() => t.remove(), isError ? 6000 : 3500);
}

// ---- dialogs (native <dialog>: focus trap, Esc to cancel) ----
function openDialog(build: (dlg: HTMLDialogElement, done: (v: any) => void) => void): Promise<any> {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "admin-dialog";
    let result: any = null;
    build(dlg, (v) => { result = v; dlg.close(); });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

const el = (tag: string, cls?: string, text?: string): any => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

export function confirmDialog(message: string, opts: { title?: string; confirmLabel?: string; danger?: boolean } = {}): Promise<boolean> {
  return openDialog((dlg, done) => {
    dlg.append(el("h3", "", opts.title ?? "Are you sure?"), el("p", "", message));
    const row = el("div", "dialog-actions");
    const cancel = el("button", "secondary-btn", "Cancel");
    const ok = el("button", opts.danger ? "danger-btn" : "primary-btn", opts.confirmLabel ?? "Confirm");
    cancel.onclick = () => done(false);
    ok.onclick = () => done(true);
    row.append(cancel, ok);
    dlg.append(row);
    (opts.danger ? cancel : ok).setAttribute("autofocus", "");
  }).then((v) => v === true);
}

export function showCode(title: string, code: string): Promise<void> {
  return openDialog((dlg, done) => {
    dlg.classList.add("wide");
    dlg.append(el("h3", "", title));
    const pre = el("pre", "code-view");
    pre.textContent = code;
    const row = el("div", "dialog-actions");
    const copy = el("button", "secondary-btn", "Copy");
    const close = el("button", "primary-btn", "Close");
    copy.onclick = async () => { await navigator.clipboard?.writeText(code); copy.textContent = "Copied"; };
    close.onclick = () => done(null);
    close.setAttribute("autofocus", "");
    row.append(copy, close);
    dlg.append(pre, row);
  }).then(() => {});
}

// Masked password entry with show/hide and a generator. Resolves to the password or null.
export function askPassword(username: string): Promise<string | null> {
  return openDialog((dlg, done) => {
    dlg.append(el("h3", "", "Reset password"), el("p", "", `Set a new password for "${username}". They will be logged out everywhere.`));
    const input = el("input") as HTMLInputElement;
    input.type = "password";
    input.minLength = 6;
    input.maxLength = 128;
    input.autocomplete = "new-password";
    input.placeholder = "New password (min 6 characters)";
    input.setAttribute("autofocus", "");
    const tools = el("div", "dialog-tools");
    const show = el("button", "link-btn", "Show");
    const gen = el("button", "link-btn", "Generate");
    show.type = gen.type = "button";
    show.onclick = () => {
      input.type = input.type === "password" ? "text" : "password";
      show.textContent = input.type === "password" ? "Show" : "Hide";
    };
    gen.onclick = () => {
      const bytes = crypto.getRandomValues(new Uint8Array(9));
      input.value = btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, "x");
      input.type = "text";
      show.textContent = "Hide";
      input.select();
    };
    tools.append(show, gen);
    const err = el("p", "dialog-error");
    const row = el("div", "dialog-actions");
    const cancel = el("button", "secondary-btn", "Cancel");
    const ok = el("button", "primary-btn", "Reset password");
    cancel.type = "button";
    cancel.onclick = () => done(null);
    ok.onclick = () => {
      if (input.value.length < 6) { err.textContent = "Password must be at least 6 characters."; input.focus(); return; }
      done(input.value);
    };
    input.onkeydown = (e) => { if (e.key === "Enter") ok.click(); };
    row.append(cancel, ok);
    dlg.append(input, tools, err, row);
  });
}

// ---- busy state: disable the control that started a request until it finishes ----
let trigger: HTMLElement | null = null;
let triggerAt = 0;
const remember = (e: Event) => {
  const t = e.target as HTMLElement | null;
  if (t?.closest(".admin-dialog")) return; // keep the button that opened the dialog as the trigger
  triggerAt = Date.now();
  const submitter = (e as SubmitEvent).submitter as HTMLElement | null;
  trigger = submitter ?? (t?.closest("button, select") as HTMLElement | null);
};
document.addEventListener("click", remember, true);
document.addEventListener("change", remember, true);
document.addEventListener("submit", remember, true);

const realFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const el = (Date.now() - triggerAt < 60_000 ? trigger : null) as (HTMLButtonElement | HTMLSelectElement) | null;
  trigger = null;
  const label = el instanceof HTMLButtonElement ? el.textContent : null;
  if (el) {
    el.disabled = true;
    el.classList.add("is-busy");
    if (el instanceof HTMLButtonElement && label && label.trim().length > 1) el.textContent = "Working…";
  }
  try {
    return await realFetch(...args);
  } finally {
    if (el) {
      el.disabled = false;
      el.classList.remove("is-busy");
      if (el instanceof HTMLButtonElement && label !== null) el.textContent = label;
    }
  }
};
