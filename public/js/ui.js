// Utilitários de interface: escape de HTML, avatares, datas, toasts e modais.

/** Todo texto vindo da API passa por aqui antes de entrar no HTML (evita XSS). */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export const firstName = (name = '') => name.trim().split(/\s+/)[0] || '';

function hue(text) {
  let h = 0;
  for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}

export function avatar(user, size = '') {
  const name = user?.name ?? '?';
  const initials = name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
  const bg = `hsl(${hue(name)} 45% 55%)`;
  const inner = user?.avatar_url
    ? `<img src="${esc(user.avatar_url)}" alt="" loading="lazy">`
    : esc(initials);
  return `<span class="avatar ${size}" style="--avatar-bg:${bg}" title="${esc(name)}">${inner}</span>`;
}

export const userHandle = (user) => `@${esc(user?.username ?? '')}`;

export function userLink(user, content, cls = '') {
  if (!user?.username) return `<span class="${cls}">${content}</span>`;
  return `<a class="user-link ${cls}" href="#/u/${encodeURIComponent(user.username)}" aria-label="Ver perfil de @${esc(user.username)}">${content}</a>`;
}

const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
export function timeAgo(iso) {
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'agora mesmo';
  const units = [['minute', 60], ['hour', 3600], ['day', 86400], ['week', 604800], ['month', 2629800], ['year', 31557600]];
  let chosen = units[0];
  for (const unit of units) if (abs >= unit[1]) chosen = unit;
  const text = rtf.format(Math.round(diff / chosen[1]), chosen[0]);
  return text.replace(/^daqui a/, 'em');
}
export const fullDate = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'long', timeStyle: 'short' });

/* ---------------- toasts ---------------- */
export function toast(message, type = 'ok') {
  const root = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === 'error' ? 'x' : 'sparkle')}<span>${esc(message)}</span>`;
  root.append(el);
  setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; }, 3200);
  setTimeout(() => el.remove(), 3600);
}

/* ---------------- modais ---------------- */
const stack = [];

export function openModal({ title, body, footer = '', className = '', onClose } = {}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal ${className}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button></div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  const entry = { backdrop, onClose, previousFocus: document.activeElement };
  const close = () => closeModal(entry);
  entry.close = close;
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  backdrop.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  document.getElementById('modal-root').append(backdrop);
  stack.push(entry);
  document.body.style.overflow = 'hidden';
  setTimeout(() => backdrop.querySelector('textarea, input:not([type=file]), .modal-foot .btn-primary')?.focus(), 30);
  return { el: backdrop.querySelector('.modal'), close };
}

function closeModal(entry) {
  const index = stack.indexOf(entry);
  if (index === -1) return;
  stack.splice(index, 1);
  entry.backdrop.remove();
  entry.onClose?.();
  if (!stack.length) document.body.style.overflow = '';
  entry.previousFocus?.focus?.();
}

export const closeTopModal = () => stack.at(-1)?.close();
export const hasModal = () => stack.length > 0;
export const closeAllModals = () => [...stack].reverse().forEach((m) => m.close());

export function confirmDialog({ title, message, confirm = 'Confirmar', danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const modal = openModal({
      title,
      body: `<p>${esc(message)}</p>`,
      footer: `<button class="btn btn-soft" data-close>Cancelar</button>
               <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(confirm)}</button>`,
      onClose: () => { if (!answered) resolve(false); },
    });
    modal.el.querySelector('[data-ok]').addEventListener('click', () => { answered = true; resolve(true); modal.close(); });
  });
}

/** Coloca um botão em estado de carregamento enquanto a promessa executa. */
export async function busy(button, task) {
  if (!button) return task();
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span>`;
  try { return await task(); } finally {
    if (button.isConnected) { button.disabled = false; button.innerHTML = original; }
  }
}
