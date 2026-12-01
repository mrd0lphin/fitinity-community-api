// Fitinity Community — front-end (JavaScript puro, sem build).
// Consome todos os endpoints da API REST: auth, perfil/avatar, publicações, curtidas e comentários.
import { api, session, onUnauthorized } from './api.js';
import {
  esc, icon, avatar, timeAgo, fullDate, toast, openModal, confirmDialog, busy,
  firstName, closeTopModal, hasModal, closeAllModals, userLink, userHandle,
} from './ui.js';

const PAGE_SIZE = 10;
const MAX_CONTENT = 5000;
const MAX_COMMENT = 2000;
const MAX_UPLOAD = 5 * 1024 * 1024;

// A API não possui categorias: elas são inferidas por hashtags e palavras-chave do texto.
const CATEGORIES = [
  { id: 'all', label: 'Todos', icon: 'sparkle' },
  { id: 'corrida', label: 'Corrida', icon: 'run', tag: '#corrida', words: ['#corrida', 'corrida', 'correr', 'corri ', ' km', 'maratona', 'pace'] },
  { id: 'forca', label: 'Força', icon: 'dumbbell', tag: '#forca', words: ['#forca', 'forca', 'treino', 'academia', 'musculacao', 'agachamento', 'supino', 'crossfit'] },
  { id: 'natureza', label: 'Natureza', icon: 'leaf', tag: '#natureza', words: ['#natureza', 'natureza', 'trilha', 'parque', 'praia', 'montanha', 'ar livre', 'bike', 'pedal'] },
  { id: 'bem-estar', label: 'Bem-estar', icon: 'flower', tag: '#bemestar', words: ['#bemestar', 'bem-estar', 'bem estar', 'yoga', 'meditacao', 'respir', 'sono', 'alongamento', 'agua'] },
];

const VIEWS = {
  feed: { crumb: 'Comunidade', subtitle: 'Um novo dia para se conectar.', tab: 'community' },
  explorar: { crumb: 'Explorar', subtitle: 'Descubra o movimento da comunidade.' },
  salvos: { crumb: 'Salvos', subtitle: 'Inspirações guardadas para rever depois.', tab: 'saved' },
  perfil: { crumb: 'Meu perfil', subtitle: 'O seu espaço na comunidade.', tab: 'mine' },
  pessoas: { crumb: 'Pessoas', subtitle: 'Encontre seu próximo incentivo. Busque pelo @ de alguém.' },
  usuario: { crumb: 'Perfil da comunidade', subtitle: 'Conheça quem se movimenta com você.' },
};

const state = {
  me: null,
  view: 'feed',
  tab: 'community',
  category: 'all',
  search: '',
  sort: 'recent',
  feed: { posts: [], page: 0, totalPages: 1, total: 0, loading: false },
  all: null, // todas as publicações (usado em "Minhas publicações", Explorar e estatísticas)
  allPromise: null,
  saved: [],
  people: { users: [], page: 0, totalPages: 1, loading: false, error: '', request: 0 },
  member: null,
};
const cache = new Map(); // id -> publicação mais recente conhecida
const commentCache = new Map();
const pendingLikes = new Set();
let expiryTimer;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const normalize = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const isMine = (post) => post.author?.id === state.me?.id;

/* =============================== DADOS LOCAIS =============================== */
const savedKey = () => `fitinity.saved.${state.me.id}`;
const savedIds = () => { try { return JSON.parse(localStorage.getItem(savedKey())) ?? []; } catch { return []; } };
const isSaved = (id) => savedIds().includes(id);
function setSaved(id, value) {
  const ids = savedIds().filter((x) => x !== id);
  if (value) ids.unshift(id);
  localStorage.setItem(savedKey(), JSON.stringify(ids));
}

/* =============================== CATEGORIAS =============================== */
function categoryOf(post) {
  const text = ` ${normalize(post.content)} `;
  return CATEGORIES.slice(1).find((c) => c.words.some((w) => text.includes(w))) ?? null;
}
function matchesFilters(post) {
  if (state.category !== 'all' && categoryOf(post)?.id !== state.category) return false;
  if (state.search) {
    const q = normalize(state.search);
    if (!normalize(post.content).includes(q) && !normalize(`${post.author?.name} @${post.author?.username}`).includes(q)) return false;
  }
  return true;
}
function sortPosts(list) {
  const sorted = [...list];
  if (state.sort === 'popular') sorted.sort((a, b) => (b.likes_count + b.comments_count) - (a.likes_count + a.comments_count) || b.id - a.id);
  else sorted.sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || b.id - a.id);
  return sorted;
}

/* =============================== PESSOAS E PERFIS SOCIAIS =============================== */
const usernameHint = 'Escolha de 3 a 30 caracteres: letras sem acentos, números, ponto ou _. Não comece nem termine com ponto.';
const validUsername = (value) => /^[a-z0-9_][a-z0-9._]{1,28}[a-z0-9_]$/.test(value);

function peopleResults() {
  const root = $('#people-results');
  if (!root || state.view !== 'pessoas') return;
  const people = state.people;
  root.setAttribute('aria-busy', String(people.loading));
  if (people.loading && !people.users.length) root.innerHTML = skeletons(1);
  else if (people.error) root.innerHTML = emptyState('Não foi possível buscar', people.error);
  else root.innerHTML = people.users.length ? people.users.map(user => userLink(user,
    `${avatar(user, 'md')}<div><strong>${esc(user.name)}</strong><span>${userHandle(user)}</span></div>${icon('chevron')}`,
    'card person-card')).join('') : emptyState('Nenhuma pessoa encontrada', 'Tente outro @nome de usuário.');
  $('#list-foot').innerHTML = people.loading ? '<p class="muted small">Buscando pessoas…</p>'
    : people.page < people.totalPages ? '<button class="btn btn-soft" data-action="more-people">Carregar mais pessoas</button>' : '';
}

async function loadPeople(append = false) {
  if (!state.me || state.view !== 'pessoas' || (append && state.people.loading)) return;
  const people = state.people;
  const request = ++people.request;
  const viewerId = state.me.id;
  const query = state.search;
  const page = append ? people.page + 1 : 1;
  if (!append) { people.users = []; people.page = 0; people.totalPages = 1; }
  people.loading = true; people.error = ''; peopleResults();
  try {
    const result = await api.searchUsers(query, { page, limit: 20 });
    if (request !== people.request || state.me?.id !== viewerId || state.view !== 'pessoas') return;
    people.users = append ? [...people.users, ...result.data] : result.data;
    people.page = result.pagination.page; people.totalPages = result.pagination.totalPages;
  } catch (error) {
    if (request !== people.request || state.me?.id !== viewerId) return;
    people.error = error.message;
  } finally {
    if (request === people.request && state.me?.id === viewerId && state.view === 'pessoas') {
      people.loading = false; peopleResults();
    }
  }
}

function publicStats(profile) {
  return `<div class="stat"><strong>${profile.posts_count}</strong><span>publicações</span></div>
    <div class="stat"><strong>${profile.likes_received}</strong><span>curtidas recebidas</span></div>
    <div class="stat"><strong>${profile.comments_received}</strong><span>comentários recebidos</span></div>`;
}

function renderMemberView() {
  if (state.view !== 'usuario' || !state.member) return;
  $('#crumb-current').textContent = 'Perfil da comunidade';
  $$('[data-nav]').forEach(a => a.classList.remove('is-active'));
  const profile = state.member.profile;
  const header = profile ? `<section class="card profile-card" aria-label="Perfil de @${esc(profile.username)}">
    <div class="profile-top">${avatar(profile, 'xl')}<div class="profile-info"><h2>${esc(profile.name)}</h2>
      <p class="profile-handle">${userHandle(profile)}</p><p class="muted">Na comunidade desde ${esc(new Date(profile.created_at).toLocaleDateString('pt-BR', {month:'long', year:'numeric'}))}</p></div></div>
    ${profile.id === state.me.id ? '<div class="profile-actions"><button class="btn btn-soft btn-sm" data-action="edit-profile">Editar meu perfil</button></div>' : ''}
    <div class="stats public-stats" id="member-stats">${publicStats(profile)}</div></section>` : '';
  $('#view').innerHTML = `${greet(VIEWS.usuario.subtitle)}<a class="link member-back" href="#/pessoas">← Voltar para pessoas</a>${header}
    <h3>Publicações ${profile ? `de ${userHandle(profile)}` : ''}</h3><div id="member-posts" class="posts"></div><div id="member-foot" class="load-more"></div>`;
  renderMemberList();
}

function renderMemberList() {
  const member = state.member;
  const root = $('#member-posts');
  if (!member || !root || state.view !== 'usuario') return;
  if (!member.page && !member.loading && !member.error) return loadMemberPage();
  if (member.loading && !member.posts.length) root.innerHTML = skeletons();
  else if (member.error) root.innerHTML = `<div class="card empty"><h4>Não foi possível abrir o perfil</h4><p>${esc(member.error)}</p><button class="btn btn-soft" data-action="retry-member">Tentar novamente</button></div>`;
  else {
    const posts = sortPosts(member.posts).filter(matchesFilters);
    root.innerHTML = posts.length ? posts.map(renderPostCard).join('') : emptyState('Nenhuma publicação por aqui', state.search ? 'Tente outro termo de busca.' : 'Os próximos momentos desta pessoa aparecerão aqui.');
  }
  $('#member-foot').innerHTML = member.page < member.totalPages && !member.error ? `<button class="btn btn-soft" data-action="more-member" ${member.loading ? 'disabled' : ''}>${member.loading ? 'Carregando…' : 'Carregar mais publicações'}</button>` : '';
}

async function loadMemberPage(append = false) {
  const member = state.member;
  if (!member || member.loading || !state.me) return;
  const viewerId = state.me.id;
  const page = append ? member.page + 1 : 1;
  member.loading = true; member.error = '';
  renderMemberView();
  try {
    const [profile, result] = await Promise.all([
      api.publicUser(member.username), api.userPosts(member.username, {page, limit: PAGE_SIZE}),
    ]);
    if (state.member !== member || state.me?.id !== viewerId) return;
    member.profile = profile;
    member.posts = append ? [...member.posts, ...result.data] : result.data;
    member.page = result.pagination.page; member.totalPages = result.pagination.totalPages;
    member.posts.forEach(post => cache.set(post.id, post));
  } catch (error) {
    if (state.member !== member || state.me?.id !== viewerId) return;
    member.error = error.message;
  } finally {
    member.loading = false;
    if (state.member === member && state.me?.id === viewerId && state.view === 'usuario') renderMemberView();
  }
}

/* =============================== RENDERIZAÇÃO: POSTS =============================== */
function formatContent(text) {
  return esc(text).replace(/(^|\s)(#[\p{L}\d_-]+)/gu, '$1<span class="hashtag">$2</span>');
}

function renderPostMain(post) {
  const cat = categoryOf(post);
  const edited = new Date(post.updated_at) - new Date(post.created_at) > 1500;
  const saved = isSaved(post.id);
  return `
    <header class="post-head">
      ${userLink(post.author, avatar(post.author, 'md'), 'avatar-link')}
      <div class="post-who">
        <strong>${userLink(post.author, esc(post.author?.name))}${isMine(post) ? ' <span class="muted small">(você)</span>' : ''}</strong>
        <span class="member-handle">${userLink(post.author, userHandle(post.author))}</span>
        <span class="post-meta">
          <time datetime="${esc(post.created_at)}" title="${esc(fullDate(post.created_at))}">${esc(timeAgo(post.created_at))}</time>
          · ${icon('globe')} Comunidade
          ${edited ? `· <span title="Editado em ${esc(fullDate(post.updated_at))}">editado</span>` : ''}
          ${cat ? `<span class="tag-pill">${icon(cat.icon)}${esc(cat.label)}</span>` : ''}
        </span>
      </div>
      <div class="post-menu">
        <button class="icon-btn" data-action="post-menu" aria-label="Opções da publicação" aria-haspopup="menu">${icon('more')}</button>
      </div>
    </header>
    <p class="post-body">${formatContent(post.content)}</p>
    ${post.image_url ? `<button class="post-img" data-action="open-post" aria-label="Abrir publicação"><img src="${esc(post.image_url)}" alt="Imagem publicada por ${esc(post.author?.name)}" loading="lazy"></button>` : ''}
    <footer class="post-actions">
      <button class="act ${post.liked_by_me ? 'liked' : ''}" data-action="like" aria-pressed="${post.liked_by_me}" aria-label="${post.liked_by_me ? 'Remover curtida' : 'Curtir'}">
        ${icon('heart')}<span>${post.likes_count}</span>
      </button>
      <button class="act" data-action="toggle-comments" aria-label="Comentários">${icon('message')}<span>${post.comments_count}</span></button>
      <span class="spacer"></span>
      <button class="act ${saved ? 'saved' : ''}" data-action="save" aria-pressed="${saved}" title="${saved ? 'Remover dos salvos' : 'Salvar'}">${icon('bookmark')}</button>
      <button class="act" data-action="share" title="Copiar link">${icon('link')}</button>
    </footer>`;
}

const renderPostCard = (post) => `
  <article class="post" data-post-id="${post.id}">
    <div class="post-main">${renderPostMain(post)}</div>
    <div class="comments" hidden></div>
  </article>`;

function renderTile(post) {
  const media = post.image_url
    ? `<img src="${esc(post.image_url)}" alt="" loading="lazy">`
    : `<div class="tile-text">${formatContent(post.content.length > 220 ? `${post.content.slice(0, 220)}…` : post.content)}</div>`;
  return `
    <button class="tile" data-action="open-post" data-id="${post.id}" data-tile-id="${post.id}">
      ${media}
      <span class="tile-foot">${avatar(post.author, 'sm')}<span class="grow">${esc(post.author?.name)}</span>
        <span class="n">${icon('heart')}${post.likes_count}</span><span class="n">${icon('message')}${post.comments_count}</span></span>
    </button>`;
}

/** Atualiza a publicação em todos os lugares em que aparece (feed, perfil, modal, explorar). */
function updatePost(post) {
  cache.set(post.id, post);
  const replace = (list) => { const i = list?.findIndex((p) => p.id === post.id); if (i > -1) list[i] = post; };
  replace(state.feed.posts);
  replace(state.all);
  replace(state.saved);
  const previous = state.member?.posts.find(p => p.id === post.id);
  if (previous && state.member.profile) {
    state.member.profile.likes_received += post.likes_count - previous.likes_count;
    state.member.profile.comments_received += post.comments_count - previous.comments_count;
  }
  replace(state.member?.posts);
  $$(`[data-post-id="${post.id}"] > .post-main`).forEach((el) => { el.innerHTML = renderPostMain(post); });
  $$(`[data-tile-id="${post.id}"]`).forEach((el) => { el.outerHTML = renderTile(post); });
  refreshSidePanels();
}

function addPost(post) {
  cache.set(post.id, post);
  state.feed.posts.unshift(post);
  state.feed.total += 1;
  state.all?.unshift(post);
  if (state.member?.profile?.id === post.user_id) {
    // A inserção desloca os offsets; recarregue a paginação deste perfil.
    state.member.posts = [];
    state.member.page = 0;
  }
  renderCurrentList();
  refreshSidePanels();
}

function removePost(id) {
  cache.delete(id);
  // Uma exclusão desloca os offsets das páginas seguintes: refaça a primeira página.
  state.feed = { posts: [], page: 0, totalPages: 1, total: 0, loading: false };
  if (state.all) state.all = state.all.filter((p) => p.id !== id);
  state.saved = state.saved.filter((p) => p.id !== id);
  setSaved(id, false);
  if (state.member?.posts.some(p => p.id === id)) { state.member.posts = []; state.member.page = 0; }
  $$(`[data-post-id="${id}"]`).forEach((el) => {
    if (el.closest('.modal-detail')) closeTopModal();
    else el.remove();
  });
  $$(`[data-tile-id="${id}"]`).forEach((el) => el.remove());
  renderCurrentList();
  refreshSidePanels();
}

/* =============================== CARREGAMENTO =============================== */
async function loadFeedPage(page) {
  const feed = state.feed;
  if (feed.loading) return [];
  feed.loading = true;
  try {
    const res = await api.listPosts({ page, limit: PAGE_SIZE });
    const known = new Set(feed.posts.map((p) => p.id));
    const fresh = res.data.filter((p) => !known.has(p.id));
    fresh.forEach((p) => cache.set(p.id, p));
    feed.posts.push(...fresh);
    feed.page = page;
    feed.totalPages = res.pagination.totalPages;
    feed.total = res.pagination.total;
    return fresh;
  } finally {
    feed.loading = false;
  }
}

/** Percorre todas as páginas de GET /api/posts (limite 100 por página). */
function loadAll(force = false) {
  if (state.all && !force) return Promise.resolve(state.all);
  if (state.allPromise && !force) return state.allPromise;
  state.allPromise = (async () => {
    const list = [];
    let page = 1;
    let totalPages = 1;
    do {
      const res = await api.listPosts({ page, limit: 100 });
      list.push(...res.data);
      totalPages = res.pagination.totalPages;
      page += 1;
    } while (page <= totalPages && page <= 30);
    list.forEach((p) => cache.set(p.id, p));
    state.all = list;
    return list;
  })().finally(() => { state.allPromise = null; });
  return state.allPromise;
}

/** Salvos ficam no navegador; cada um é buscado em GET /api/posts/:id. */
async function loadSaved() {
  const ids = savedIds();
  const results = await Promise.allSettled(ids.map((id) => api.getPost(id)));
  const posts = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') { posts.push(r.value); cache.set(r.value.id, r.value); }
    else if (r.reason?.status === 404) setSaved(ids[i], false);
  });
  state.saved = posts;
  return posts;
}

/* =============================== VIEWS =============================== */
function greet(subtitle) {
  return `
    <div class="greet">
      <div><h1>Olá, ${esc(firstName(state.me.name))} ${icon('sun')}</h1><p>${esc(subtitle)}</p></div>
      <span class="pill">${icon('leaf')}energia boa, sempre</span>
    </div>`;
}

const heroHtml = () => `
  <section class="hero">
    <p class="eyebrow">Bem-estar em boa companhia</p>
    <h2>Movimente o corpo.<br>Conecte a sua energia.</h2>
    <button class="hero-cta" data-action="new-post">${icon('sun')}Compartilhe o seu momento</button>
    <span class="hero-badge">${icon('leaf')}</span>
    <span class="hero-foot">Respire. Mova-se. Conecte-se.</span>
  </section>`;

const catsHtml = () => `
  <section class="card cats" role="toolbar" aria-label="Filtrar por categoria">
    ${CATEGORIES.map((c) => `
      <button class="cat ${state.category === c.id ? 'is-active' : ''}" data-action="cat" data-cat="${c.id}" aria-pressed="${state.category === c.id}">
        <span class="cat-ic">${icon(c.icon)}</span>${esc(c.label)}
      </button>`).join('')}
  </section>`;

const composerHtml = () => `
  <section class="card composer">
    ${avatar(state.me, 'md')}
    <button class="composer-input" data-action="new-post">Como você se movimentou hoje?</button>
    <button class="icon-btn" data-action="new-post" data-pick-image="1" aria-label="Publicar com imagem">${icon('image')}</button>
  </section>`;

function tabsHtml() {
  const tabs = [['community', 'Comunidade'], ['mine', 'Minhas publicações'], ['saved', 'Salvos']];
  return `
    <div class="tabs-row">
      <div class="tabs" role="tablist">
        ${tabs.map(([id, label]) => `<button class="tab ${state.tab === id ? 'is-active' : ''}" role="tab" aria-selected="${state.tab === id}" data-action="tab" data-tab="${id}">${label}</button>`).join('')}
      </div>
      <button class="sort-btn" data-action="sort" title="Alterar ordenação">${icon(state.sort === 'recent' ? 'clock' : 'heart')}${state.sort === 'recent' ? 'Mais recentes' : 'Mais curtidas'}</button>
    </div>
    <div class="posts" id="post-list"></div>
    <div id="list-foot" class="load-more"></div>`;
}

function profileHtml() {
  const me = state.me;
  const since = new Date(me.created_at).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  return `
    <section class="card profile-card">
      <div class="profile-top">
        <div class="avatar-edit">${avatar(me, 'xl')}
          <button class="cam" data-action="change-avatar" aria-label="Trocar foto de perfil">${icon('camera')}</button></div>
        <div class="profile-info">
          <h2>${esc(me.name)}</h2>
          <p class="profile-handle">${userHandle(me)}</p>
          <p class="muted">Na comunidade desde ${esc(since)}</p>
        </div>
      </div>
      <div class="profile-actions">
        <button class="btn btn-soft btn-sm" data-action="edit-profile">${icon('edit')}Editar perfil</button>
        <button class="btn btn-soft btn-sm" data-action="change-avatar">${icon('camera')}${me.avatar_url ? 'Trocar foto' : 'Adicionar foto'}</button>
        ${me.avatar_url ? `<button class="btn btn-soft btn-sm" data-action="remove-avatar">${icon('trash')}Remover foto</button>` : ''}
        <button class="btn btn-soft btn-sm" data-action="logout">${icon('logout')}Sair</button>
      </div>
      <div class="stats" id="profile-stats">${statsHtml()}</div>
    </section>`;
}

function statsHtml() {
  const mine = state.all?.filter(isMine);
  const v = (n) => (mine ? n : '–');
  return `
    <div class="stat"><strong>${v(mine?.length)}</strong><span>publicações</span></div>
    <div class="stat"><strong>${v(mine?.reduce((s, p) => s + p.likes_count, 0))}</strong><span>curtidas recebidas</span></div>
    <div class="stat"><strong>${v(mine?.reduce((s, p) => s + p.comments_count, 0))}</strong><span>comentários recebidos</span></div>
    <div class="stat"><strong>${savedIds().length}</strong><span>posts salvos</span></div>`;
}

function renderView() {
  const view = VIEWS[state.view];
  $$('[data-nav]').forEach((a) => a.classList.toggle('is-active', a.dataset.nav === state.view));
  $('#crumb-current').textContent = view.crumb;
  const root = $('#view');
  $('#search-input').placeholder = state.view === 'pessoas' ? 'Buscar por @usuario…' : 'Buscar publicações ou @autor…';
  $('#search-input').setAttribute('aria-label', state.view === 'pessoas' ? 'Buscar pessoas por nome de usuário' : 'Buscar publicações');
  if (state.view === 'pessoas') {
    root.innerHTML = `${greet(view.subtitle)}<p class="muted">Use o nome de usuário para encontrar pessoas. E-mails ficam privados.</p><div id="people-results" class="people-results"></div><div id="list-foot" class="load-more"></div>`;
  } else if (state.view === 'usuario') {
    renderMemberView();
    return;
  } else if (state.view === 'explorar') {
    root.innerHTML = `${greet(view.subtitle)}${catsHtml()}
      <div class="tabs-row"><div class="tabs"><span class="tab is-active">Em destaque</span></div>
        <button class="sort-btn" data-action="sort">${icon(state.sort === 'recent' ? 'clock' : 'heart')}${state.sort === 'recent' ? 'Mais recentes' : 'Mais curtidas'}</button></div>
      <div id="explore-grid" class="explore-grid"></div><div id="list-foot"></div>`;
  } else if (state.view === 'perfil') {
    root.innerHTML = `${greet(view.subtitle)}${profileHtml()}${tabsHtml()}`;
  } else if (state.view === 'salvos') {
    root.innerHTML = `${greet(view.subtitle)}${catsHtml()}${tabsHtml()}`;
  } else {
    root.innerHTML = `${greet(view.subtitle)}${heroHtml()}${catsHtml()}${composerHtml()}${tabsHtml()}`;
  }
  renderCurrentList();
}

function emptyState(title, text, withButton = false) {
  return `<div class="card empty"><span class="icon-bubble">${icon('leaf')}</span><h4>${esc(title)}</h4><p>${esc(text)}</p>
    ${withButton ? `<button class="btn btn-primary btn-sm" data-action="new-post">${icon('plus')}Criar publicação</button>` : ''}</div>`;
}
const skeletons = (n = 2) => Array.from({ length: n }, () => '<div class="skeleton"></div>').join('');

let listToken = 0;
async function renderCurrentList() {
  if (state.view === 'pessoas') return loadPeople();
  if (state.view === 'usuario') return renderMemberList();
  if (state.view === 'explorar') return renderExplore();
  const list = $('#post-list');
  const foot = $('#list-foot');
  if (!list) return;
  const token = ++listToken;
  const filtered = (posts) => sortPosts(posts).filter(matchesFilters);
  const filterHint = state.category !== 'all' || state.search;

  try {
    if (state.tab === 'community') {
      if (state.feed.page === 0) {
        list.innerHTML = skeletons();
        foot.innerHTML = '';
        await loadFeedPage(1);
        if (token !== listToken) return;
      }
      const posts = filtered(state.feed.posts);
      list.innerHTML = posts.length ? posts.map(renderPostCard).join('')
        : filterHint ? emptyState('Nada por aqui com esse filtro', 'Tente outra categoria ou termo de busca, ou carregue mais publicações.')
          : emptyState('A comunidade está esperando por você', 'Seja a primeira pessoa a compartilhar um momento.', true);
      renderFeedFoot();
    } else if (state.tab === 'mine') {
      list.innerHTML = skeletons();
      foot.innerHTML = '';
      const all = await loadAll();
      if (token !== listToken) return;
      const posts = filtered(all.filter(isMine));
      list.innerHTML = posts.length ? posts.map(renderPostCard).join('')
        : filterHint ? emptyState('Nenhuma publicação sua com esse filtro', 'Experimente limpar a busca ou escolher “Todos”.')
          : emptyState('Você ainda não publicou', 'Compartilhe seu treino, sua conquista ou só um momento bom.', true);
    } else {
      list.innerHTML = skeletons(1);
      foot.innerHTML = '';
      const saved = await loadSaved();
      if (token !== listToken) return;
      const posts = filtered(saved);
      list.innerHTML = posts.length ? posts.map(renderPostCard).join('')
        : emptyState('Nenhum post salvo', 'Toque no marcador de uma publicação para guardá-la aqui.');
    }
  } catch (error) {
    if (token !== listToken) return;
    list.innerHTML = `<div class="card empty"><h4>Não foi possível carregar</h4><p>${esc(error.message)}</p>
      <button class="btn btn-soft btn-sm" data-action="retry">Tentar novamente</button></div>`;
  }
}

function renderFeedFoot() {
  const foot = $('#list-foot');
  if (!foot || state.tab !== 'community') return;
  const { page, totalPages, posts, total } = state.feed;
  if (page < totalPages) {
    foot.innerHTML = `<button class="btn btn-soft" data-action="load-more">Carregar mais publicações <span class="muted small">(${posts.length} de ${total})</span></button>`;
  } else if (posts.length) {
    foot.innerHTML = `<p class="muted small" style="text-align:center">Você está em dia com a comunidade ✓</p>`;
  } else foot.innerHTML = '';
}

async function loadMore(button) {
  await busy(button, async () => {
    const fresh = await loadFeedPage(state.feed.page + 1);
    const list = $('#post-list');
    if (state.sort === 'recent' && list?.querySelector('.post')) {
      list.insertAdjacentHTML('beforeend', fresh.filter(matchesFilters).map(renderPostCard).join(''));
    } else {
      await renderCurrentList();
    }
  });
  renderFeedFoot();
}

async function renderExplore() {
  const grid = $('#explore-grid');
  if (!grid) return;
  const token = ++listToken;
  if (!state.all) grid.innerHTML = skeletons(2);
  try {
    const all = await loadAll();
    if (token !== listToken) return;
    const posts = sortPosts(all).filter(matchesFilters);
    // Primeiro as publicações com imagem, que são o destaque desta tela.
    posts.sort((a, b) => (b.image_url ? 1 : 0) - (a.image_url ? 1 : 0));
    grid.innerHTML = posts.length ? posts.map(renderTile).join('')
      : emptyState('Nada encontrado', 'Tente outra categoria ou termo de busca.');
    grid.style.columns = posts.length ? '' : 'auto';
  } catch (error) {
    grid.innerHTML = `<div class="card empty"><h4>Não foi possível carregar</h4><p>${esc(error.message)}</p></div>`;
  }
}

/* =============================== PAINÉIS LATERAIS =============================== */
function refreshSidePanels() {
  const stats = $('#profile-stats');
  if (stats) stats.innerHTML = statsHtml();
  const memberStats = $('#member-stats');
  if (memberStats && state.member?.profile) memberStats.innerHTML = publicStats(state.member.profile);
  renderPeople();
}

function renderPeople() {
  const ul = $('#people-list');
  if (!ul || !state.all) return;
  const byAuthor = new Map();
  state.all.forEach((p) => {
    const entry = byAuthor.get(p.author.id) ?? { author: p.author, posts: 0, likes: 0 };
    entry.posts += 1;
    entry.likes += p.likes_count;
    byAuthor.set(p.author.id, entry);
  });
  const top = [...byAuthor.values()].sort((a, b) => b.posts - a.posts || b.likes - a.likes).slice(0, 5);
  ul.innerHTML = top.length ? top.map((e) => `
    <li>${userLink(e.author, avatar(e.author, 'md'), 'avatar-link')}<div><strong>${userLink(e.author, esc(e.author.name))}${e.author.id === state.me.id ? ' (você)' : ''}</strong>
      <small>${userHandle(e.author)}</small><small>${e.posts} ${e.posts === 1 ? 'publicação' : 'publicações'} · ${e.likes} ${e.likes === 1 ? 'curtida' : 'curtidas'}</small></div></li>`).join('')
    : '<li class="muted small">Ninguém publicou ainda. Que tal começar?</li>';
}

function renderWater() {
  const key = `fitinity.water.${new Date().toLocaleDateString('sv-SE')}`;
  const count = Number(localStorage.getItem(key) || 0);
  $('#cups').innerHTML = Array.from({ length: 8 }, (_, i) =>
    `<button class="cup ${i < count ? 'full' : ''}" data-action="cup" data-i="${i}" aria-label="Copo ${i + 1}">${icon('cup')}</button>`).join('');
  $('#water-bar').style.width = `${(count / 8) * 100}%`;
  $('#water-count').textContent = `${count} / 8 copos`;
  return key;
}
function setWater(i) {
  const key = `fitinity.water.${new Date().toLocaleDateString('sv-SE')}`;
  const count = Number(localStorage.getItem(key) || 0);
  const next = i + 1 === count ? i : i + 1;
  localStorage.setItem(key, String(next));
  renderWater();
  if (next === 8 && count !== 8) toast('Meta de água do dia concluída! 💧');
}

async function checkHealth() {
  const dot = $('#api-dot');
  const label = $('#api-status');
  try {
    await api.health();
    dot.className = 'dot ok';
    label.textContent = 'Comunidade conectada';
  } catch {
    dot.className = 'dot err';
    label.textContent = 'API indisponível';
  }
}

/* =============================== HEADER / USUÁRIO =============================== */
function renderMe() {
  $$('[data-me-avatar]').forEach((el) => { el.outerHTML = avatar(state.me, 'sm').replace('class="avatar sm"', 'class="avatar sm" data-me-avatar'); });
  $$('[data-me-first]').forEach((el) => { el.textContent = firstName(state.me.name); });
}

/** Depois de alterar nome/foto, reflete a mudança nas publicações já carregadas. */
function applyMeToPosts() {
  const author = { id: state.me.id, name: state.me.name, username: state.me.username, avatar_url: state.me.avatar_url };
  for (const post of cache.values()) {
    if (post.author.id === state.me.id) updatePost({ ...post, author });
  }
  $$('.comment').forEach((el) => {
    const c = commentCache.get(Number(el.dataset.commentId));
    if (c && c.user_id === state.me.id) { const updated = { ...c, author }; commentCache.set(c.id, updated); el.outerHTML = renderComment(updated); }
  });
}

function setMe(user) {
  state.me = user;
  renderMe();
  applyMeToPosts();
  if (state.view === 'perfil') {
    const card = $('.profile-card');
    if (card) card.outerHTML = profileHtml();
  }
  if (state.member?.profile?.id === user.id) {
    Object.assign(state.member.profile, { name: user.name, username: user.username, avatar_url: user.avatar_url });
    if (state.view === 'usuario') renderMemberView();
  }
  $$('.composer .avatar').forEach((el) => { el.outerHTML = avatar(state.me, 'md'); });
}

/* =============================== COMENTÁRIOS =============================== */
function renderComment(c) {
  commentCache.set(c.id, c);
  const mine = c.user_id === state.me.id;
  const edited = new Date(c.updated_at) - new Date(c.created_at) > 1500;
  return `
    <div class="comment" data-comment-id="${c.id}">
      ${userLink(c.author, avatar(c.author, 'sm'), 'avatar-link')}
      <div style="flex:1;min-width:0">
        <div class="comment-bubble">
          <div class="comment-top"><strong>${userLink(c.author, userHandle(c.author))}</strong>
            <time title="${esc(fullDate(c.created_at))}">${esc(timeAgo(c.created_at))}${edited ? ' · editado' : ''}</time></div>
          <p class="comment-text">${esc(c.content)}</p>
        </div>
        ${mine ? `<div class="comment-tools"><button data-action="edit-comment">Editar</button><button class="del" data-action="delete-comment">Excluir</button></div>` : ''}
      </div>
    </div>`;
}

const commentFormHtml = () => `
  <form class="comment-form">
    ${avatar(state.me, 'sm')}
    <input name="content" maxlength="${MAX_COMMENT}" placeholder="Escreva um comentário gentil…" autocomplete="off" aria-label="Novo comentário">
    <button class="icon-btn" type="submit" aria-label="Enviar comentário">${icon('send')}</button>
  </form>`;

async function toggleComments(postEl, { forceOpen = false, focus = true } = {}) {
  const box = $('.comments', postEl);
  if (!box.hidden && !forceOpen) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `<div class="comment-list" style="display:flex;flex-direction:column;gap:12px"><p class="muted small">Carregando comentários…</p></div>${commentFormHtml()}`;
  if (focus) $('input', box).focus();
  await loadComments(postEl, 1);
}

async function loadComments(postEl, page) {
  const id = Number(postEl.dataset.postId);
  const list = $('.comment-list', postEl);
  try {
    const res = await api.listComments(id, { page, limit: 10 });
    if (page === 1) list.innerHTML = '';
    $('.more-link', list)?.remove();
    $('.no-comments', list)?.remove();
    res.data.forEach((comment) => insertComment(list, comment));
    if (!res.data.length && page === 1) list.innerHTML = '<p class="muted small no-comments">Nenhum comentário ainda. Comece a conversa!</p>';
    if (res.pagination.page < res.pagination.totalPages) {
      list.insertAdjacentHTML('beforeend', `<button class="more-link" data-action="more-comments" data-page="${page + 1}">Ver mais comentários (${res.pagination.total - list.querySelectorAll('.comment').length})</button>`);
    }
    const post = cache.get(id);
    if (post && post.comments_count !== res.pagination.total) updatePost({ ...post, comments_count: res.pagination.total });
  } catch (error) {
    list.innerHTML = `<p class="muted small">${esc(error.message)}</p>`;
    if (error.status === 404) removePost(id);
  }
}

/** Insere uma única cópia, em ordem, mesmo que a próxima página repita um comentário recém-enviado. */
function insertComment(list, comment) {
  if (list.querySelector(`[data-comment-id="${comment.id}"]`)) return;
  const next = [...list.querySelectorAll('.comment')].find((el) => {
    const other = commentCache.get(Number(el.dataset.commentId));
    if (!other) return false;
    const difference = new Date(other.created_at) - new Date(comment.created_at);
    return difference > 0 || (difference === 0 && other.id > comment.id);
  });
  const before = next ?? $('.more-link', list);
  if (before) before.insertAdjacentHTML('beforebegin', renderComment(comment));
  else list.insertAdjacentHTML('beforeend', renderComment(comment));
}

function bumpComments(postId, delta) {
  const post = cache.get(postId);
  if (post) updatePost({ ...post, comments_count: Math.max(0, post.comments_count + delta) });
}

async function submitComment(form) {
  const postEl = form.closest('[data-post-id]');
  const postId = Number(postEl.dataset.postId);
  const input = form.elements.content;
  const content = input.value.trim();
  if (!content) { input.focus(); return; }
  await busy(form.querySelector('button[type=submit]'), async () => {
    try {
      const comment = await api.createComment(postId, content);
      input.value = '';
      $$(`[data-post-id="${postId}"] .comments:not([hidden]) .comment-list`).forEach((list) => {
        $('.no-comments', list)?.remove();
        insertComment(list, comment);
      });
      bumpComments(postId, 1);
    } catch (error) { handleError(error); }
  });
  input.focus();
}

function startEditComment(commentEl) {
  const c = commentCache.get(Number(commentEl.dataset.commentId));
  if (!c) return;
  const bubble = $('.comment-bubble', commentEl);
  const tools = $('.comment-tools', commentEl);
  tools.hidden = true;
  bubble.outerHTML = `
    <form class="comment-edit">
      <textarea name="content" maxlength="${MAX_COMMENT}" aria-label="Editar comentário">${esc(c.content)}</textarea>
      <div class="row"><button type="button" class="btn btn-ghost btn-sm" data-action="cancel-edit-comment">Cancelar</button>
        <button class="btn btn-primary btn-sm" type="submit">Salvar</button></div>
    </form>`;
  const ta = $('textarea', commentEl);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

async function submitEditComment(form) {
  const commentEl = form.closest('.comment');
  const id = Number(commentEl.dataset.commentId);
  const content = form.elements.content.value.trim();
  if (!content) { toast('O comentário não pode ficar vazio.', 'error'); return; }
  if (content === commentCache.get(id)?.content) { commentEl.outerHTML = renderComment(commentCache.get(id)); return; }
  await busy(form.querySelector('button[type=submit]'), async () => {
    try {
      const updated = await api.updateComment(id, content);
      $$(`.comment[data-comment-id="${id}"]`).forEach((el) => { el.outerHTML = renderComment(updated); });
      toast('Comentário atualizado.');
    } catch (error) { handleError(error); }
  });
}

async function deleteComment(commentEl) {
  const id = Number(commentEl.dataset.commentId);
  const postId = Number(commentEl.closest('[data-post-id]').dataset.postId);
  const ok = await confirmDialog({ title: 'Excluir comentário', message: 'Este comentário será removido permanentemente.', confirm: 'Excluir', danger: true });
  if (!ok) return;
  try {
    await api.deleteComment(id);
    commentCache.delete(id);
    $$(`.comment[data-comment-id="${id}"]`).forEach((el) => el.remove());
    bumpComments(postId, -1);
    // A exclusão também desloca os offsets dos comentários ainda não carregados.
    await Promise.all($$(`[data-post-id="${postId}"]`).filter((el) => !$('.comments', el).hidden)
      .map((el) => toggleComments(el, { forceOpen: true, focus: false })));
    toast('Comentário excluído.');
  } catch (error) { handleError(error); }
}

/* =============================== CURTIDAS / SALVOS =============================== */
async function toggleLike(id) {
  const post = cache.get(id);
  if (!post || pendingLikes.has(id)) return;
  pendingLikes.add(id);
  const liked = !post.liked_by_me;
  updatePost({ ...post, liked_by_me: liked, likes_count: Math.max(0, post.likes_count + (liked ? 1 : -1)) });
  try {
    if (liked) await api.like(id);
    else await api.unlike(id);
  } catch (error) {
    updatePost(post);
    if (error.status === 404) removePost(id);
    handleError(error);
  } finally {
    pendingLikes.delete(id);
  }
}

function toggleSave(id) {
  const post = cache.get(id);
  const value = !isSaved(id);
  setSaved(id, value);
  if (!value) state.saved = state.saved.filter((p) => p.id !== id);
  if (post) updatePost(post);
  toast(value ? 'Salvo para rever depois.' : 'Removido dos salvos.');
  if (!value && state.tab === 'saved' && state.view !== 'explorar') {
    $$(`#post-list [data-post-id="${id}"]`).forEach((el) => el.remove());
    if (!$('#post-list .post')) renderCurrentList();
  }
}

async function share(id) {
  const url = `${location.origin}/#/post/${id}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copiado para a área de transferência.');
  } catch {
    prompt('Copie o link da publicação:', url);
  }
}

/* =============================== MENU DA PUBLICAÇÃO =============================== */
function closeMenus(except) {
  $$('.post-menu .dropdown').forEach((d) => { if (d !== except) d.remove(); });
  if (except !== $('#user-dropdown')) { $('#user-dropdown').hidden = true; $('#user-pill').setAttribute('aria-expanded', 'false'); }
}

function openPostMenu(button) {
  const wrap = button.closest('.post-menu');
  const existing = $('.dropdown', wrap);
  if (existing) { existing.remove(); return; }
  const post = cache.get(Number(button.closest('[data-post-id]').dataset.postId));
  if (!post) return;
  const inModal = !!button.closest('.modal-detail');
  const saved = isSaved(post.id);
  const menu = document.createElement('div');
  menu.className = 'dropdown';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    ${inModal ? '' : `<button role="menuitem" data-action="open-post">${icon('eye')}Ver publicação</button>`}
    <button role="menuitem" data-action="save">${icon('bookmark')}${saved ? 'Remover dos salvos' : 'Salvar publicação'}</button>
    <button role="menuitem" data-action="share">${icon('link')}Copiar link</button>
    ${isMine(post) ? `<hr><button role="menuitem" data-action="edit-post">${icon('edit')}Editar publicação</button>
      <button role="menuitem" class="danger" data-action="delete-post">${icon('trash')}Excluir publicação</button>` : ''}`;
  closeMenus();
  wrap.append(menu);
}

/* =============================== EDITOR DE PUBLICAÇÃO =============================== */
function openPostEditor(post = null, { pickImage = false } = {}) {
  const editing = !!post;
  let file = null;
  let fileUrl = null;
  let removeImage = false;

  const modal = openModal({
    title: editing ? 'Editar publicação' : 'Criar publicação',
    body: `
      <div class="composer-head">${avatar(state.me, 'md')}<div><strong>${esc(state.me.name)}</strong>
        <p class="muted small" style="display:flex;gap:4px;align-items:center">${icon('globe').replace('<svg', '<svg style="width:13px;height:13px"')}Visível para toda a comunidade</p></div></div>
      <textarea name="content" maxlength="${MAX_CONTENT}" rows="5" placeholder="Como você se movimentou hoje?">${esc(post?.content ?? '')}</textarea>
      <p class="counter"><span data-count>0</span> / ${MAX_CONTENT}</p>
      <div><p class="small muted" style="margin-bottom:8px">Categoria (adiciona uma hashtag ao texto)</p>
        <div class="tag-choices">${CATEGORIES.slice(1).map((c) => `<button type="button" class="tag-choice" data-tag="${c.id}">${icon(c.icon)}${esc(c.label)}</button>`).join('')}</div></div>
      <div data-image-slot></div>
      <input type="file" name="image" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden>
      <p class="form-error" role="alert" hidden></p>`,
    footer: `<button class="btn btn-soft" data-close>Cancelar</button>
             <button class="btn btn-primary" data-submit>${editing ? 'Salvar alterações' : 'Publicar'}</button>`,
    onClose: () => { if (fileUrl) URL.revokeObjectURL(fileUrl); },
  });
  const el = modal.el;
  const ta = $('textarea', el);
  const input = $('input[type=file]', el);
  const slot = $('[data-image-slot]', el);
  const errorBox = $('.form-error', el);
  const showError = (msg) => { errorBox.textContent = msg; errorBox.hidden = !msg; };

  const syncText = () => {
    const n = ta.value.length;
    const counter = $('[data-count]', el);
    counter.textContent = n;
    counter.parentElement.classList.toggle('over', n > MAX_CONTENT);
    const text = normalize(ta.value);
    $$('.tag-choice', el).forEach((b) => {
      const cat = CATEGORIES.find((c) => c.id === b.dataset.tag);
      b.classList.toggle('is-active', text.includes(cat.tag));
    });
  };

  const renderSlot = () => {
    const currentUrl = file ? fileUrl : (editing && post.image_url && !removeImage ? post.image_url : null);
    if (currentUrl) {
      const tooBig = file && file.size > MAX_UPLOAD;
      slot.innerHTML = `
        <div class="preview"><img src="${esc(currentUrl)}" alt="Pré-visualização">
          <div class="preview-tools"><button type="button" data-pick>${icon('image')}Trocar</button>
          <button type="button" class="del" data-remove>${icon('trash')}Remover</button></div></div>
        ${file ? `<p class="muted small" style="margin-top:6px">${esc(file.name)} · ${(file.size / 1024 / 1024).toFixed(2)} MB</p>` : ''}
        ${tooBig ? '<p class="notice" style="margin-top:8px">Este arquivo passa de 5 MB e será recusado pela API.</p>' : ''}`;
    } else if (file) {
      // Arquivo que o navegador não consegue pré-visualizar (ex.: tipo não suportado).
      slot.innerHTML = `<div class="notice">Arquivo selecionado: <strong>${esc(file.name)}</strong>. Ele não parece ser uma imagem JPEG, PNG ou WebP; a API deve recusá-lo.
        <button type="button" class="link" data-remove>Remover</button></div>`;
    } else {
      slot.innerHTML = `
        ${removeImage ? `<p class="notice" style="margin-bottom:10px">A imagem atual será removida ao salvar. <button type="button" class="link" data-undo>Desfazer</button></p>` : ''}
        <div class="dropzone" data-pick tabindex="0" role="button">${icon('image')}<strong>Adicionar imagem</strong>
          <span class="small">Arraste aqui ou clique · JPEG, PNG ou WebP até 5 MB</span></div>`;
    }
    const img = $('.preview img', slot);
    if (img && file) img.addEventListener('error', () => { fileUrl = null; renderSlot(); }, { once: true });
  };

  const setFile = (f) => {
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    file = f;
    fileUrl = f && /^image\/(jpeg|png|webp)$/.test(f.type) ? URL.createObjectURL(f) : null;
    if (f) removeImage = false;
    showError('');
    renderSlot();
  };

  slot.addEventListener('click', (e) => {
    if (e.target.closest('[data-pick]')) input.click();
    else if (e.target.closest('[data-remove]')) {
      if (file) setFile(null);
      else { removeImage = true; renderSlot(); }
    } else if (e.target.closest('[data-undo]')) { removeImage = false; renderSlot(); }
  });
  slot.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-pick]')) input.click(); });
  slot.addEventListener('dragover', (e) => { e.preventDefault(); $('.dropzone', slot)?.classList.add('drag'); });
  slot.addEventListener('dragleave', () => $('.dropzone', slot)?.classList.remove('drag'));
  slot.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) setFile(f); });
  input.addEventListener('change', () => { if (input.files[0]) setFile(input.files[0]); input.value = ''; });

  $('.tag-choices', el).addEventListener('click', (e) => {
    const b = e.target.closest('.tag-choice');
    if (!b) return;
    const cat = CATEGORIES.find((c) => c.id === b.dataset.tag);
    if (b.classList.contains('is-active')) {
      const pattern = cat.id === 'forca' ? 'for[cç]a' : cat.id === 'bem-estar' ? 'bem-?estar' : cat.tag.slice(1);
      ta.value = ta.value.replace(new RegExp(`\\s*#${pattern}(?![\\p{L}\\d_])`, 'giu'), '').trimEnd();
    } else {
      ta.value = `${ta.value.trimEnd()}${ta.value.trim() ? ' ' : ''}${cat.tag}`;
    }
    syncText();
    ta.focus();
  });
  ta.addEventListener('input', syncText);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('[data-submit]', el).click(); });

  $('[data-submit]', el).addEventListener('click', async (e) => {
    const content = ta.value.trim();
    if (!content) { showError('Escreva algo para publicar — o texto é obrigatório.'); ta.focus(); return; }
    if (content.length > MAX_CONTENT) { showError(`O texto pode ter no máximo ${MAX_CONTENT} caracteres.`); return; }
    showError('');
    await busy(e.currentTarget, async () => {
      try {
        if (editing) {
          const changes = {};
          if (content !== post.content) changes.content = content;
          if (file) changes.image = file;
          else if (removeImage && post.image_url) changes.removeImage = true;
          if (!Object.keys(changes).length) { modal.close(); return; }
          const updated = await api.updatePost(post.id, changes);
          updatePost(updated);
          toast('Publicação atualizada.');
        } else {
          const created = await api.createPost(content, file);
          addPost(created);
          toast('Publicação compartilhada com a comunidade!');
          if (state.view !== 'feed' && state.view !== 'perfil' && state.view !== 'explorar') location.hash = '#/feed';
        }
        modal.close();
      } catch (error) {
        if (error.status === 401) return;
        if (error.status === 403 || error.status === 404) { modal.close(); handleError(error); if (error.status === 404) removePost(post.id); return; }
        showError(error.message);
      }
    });
  });

  syncText();
  renderSlot();
  if (pickImage) setTimeout(() => input.click(), 50);
}

async function deletePost(id) {
  const ok = await confirmDialog({
    title: 'Excluir publicação',
    message: 'A publicação, suas curtidas e comentários serão removidos permanentemente. Deseja continuar?',
    confirm: 'Excluir', danger: true,
  });
  if (!ok) return;
  try {
    await api.deletePost(id);
    removePost(id);
    toast('Publicação excluída.');
  } catch (error) {
    if (error.status === 404) removePost(id);
    handleError(error);
  }
}

/* =============================== DETALHE DA PUBLICAÇÃO =============================== */
async function openPostDetail(id, { fromRoute = false } = {}) {
  const modal = openModal({
    title: 'Publicação',
    className: 'wide modal-detail',
    body: '<div style="padding:20px"><div class="skeleton"></div></div>',
    onClose: () => { if (fromRoute && location.hash.startsWith('#/post/')) history.replaceState(null, '', `#/${state.view}`); },
  });
  try {
    const post = await api.getPost(id); // GET /api/posts/:id
    cache.set(post.id, post);
    const body = $('.modal-body', modal.el);
    body.innerHTML = renderPostCard(post);
    await toggleComments($('.post', body), { forceOpen: true, focus: false });
  } catch (error) {
    modal.close();
    if (error.status === 404) { toast('Esta publicação não existe mais.', 'error'); removePost(id); } else handleError(error);
  }
}

/* =============================== PERFIL =============================== */
function pickImageFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';
    input.addEventListener('change', () => resolve(input.files[0] ?? null), { once: true });
    input.click();
  });
}

async function changeAvatar(button) {
  const file = await pickImageFile();
  if (!file) return;
  await busy(button, async () => {
    try {
      const user = await api.uploadAvatar(file); // POST /api/users/me/avatar
      setMe(user);
      toast('Foto de perfil atualizada.');
    } catch (error) { handleError(error); }
  });
}

async function removeAvatar() {
  const ok = await confirmDialog({ title: 'Remover foto', message: 'Sua foto de perfil será excluída do servidor.', confirm: 'Remover', danger: true });
  if (!ok) return;
  try {
    await api.deleteAvatar(); // DELETE /api/users/me/avatar
    setMe(await api.me());
    toast('Foto de perfil removida.');
  } catch (error) { handleError(error); }
}

function openProfileEditor() {
  closeMenus();
  const me = state.me;
  const modal = openModal({
    title: 'Editar perfil',
    body: `
      <div class="avatar-row" data-avatar-row></div>
      <label class="field"><span>Nome</span><input name="name" value="${esc(me.name)}" maxlength="100" autocomplete="name"></label>
      <label class="field"><span>Nome de usuário (@)</span><input name="username" value="${esc(me.username)}" minlength="3" maxlength="30" autocomplete="username"><small class="muted">De 3 a 30 caracteres. Letras sem acentos, números, ponto ou _.</small></label>
      <label class="field"><span>E-mail (privado)</span><input name="email" type="email" value="${esc(me.email)}" maxlength="254" autocomplete="email"><small class="muted">Só você tem acesso ao seu e-mail nesta área da conta.</small></label>
      <p class="form-error" role="alert" hidden></p>`,
    footer: `<button class="btn btn-soft" data-close>Cancelar</button><button class="btn btn-primary" data-submit>Salvar</button>`,
  });
  const el = modal.el;
  const errorBox = $('.form-error', el);
  const showError = (msg) => { errorBox.textContent = msg; errorBox.hidden = !msg; };
  const renderAvatarRow = () => {
    $('[data-avatar-row]', el).innerHTML = `${avatar(state.me, 'xl')}
      <div><p class="small muted" style="margin-bottom:8px">JPEG, PNG ou WebP até 5 MB.</p><div class="btns">
        <button type="button" class="btn btn-soft btn-sm" data-avatar-change>${icon('camera')}${state.me.avatar_url ? 'Trocar foto' : 'Enviar foto'}</button>
        ${state.me.avatar_url ? `<button type="button" class="btn btn-soft btn-sm" data-avatar-remove>${icon('trash')}Remover</button>` : ''}</div></div>`;
  };
  renderAvatarRow();
  $('[data-avatar-row]', el).addEventListener('click', async (e) => {
    const change = e.target.closest('[data-avatar-change]');
    if (change) {
      const file = await pickImageFile();
      if (!file) return;
      await busy(change, async () => {
        try { setMe(await api.uploadAvatar(file)); showError(''); toast('Foto de perfil atualizada.'); renderAvatarRow(); } catch (error) { if (error.status !== 401) showError(error.message); }
      });
    } else if (e.target.closest('[data-avatar-remove]')) {
      try { await api.deleteAvatar(); setMe(await api.me()); toast('Foto de perfil removida.'); renderAvatarRow(); } catch (error) { if (error.status !== 401) showError(error.message); }
    }
  });
  $('[data-submit]', el).addEventListener('click', async (e) => {
    const name = $('input[name=name]', el).value.trim();
    const email = $('input[name=email]', el).value.trim().toLowerCase();
    const username = $('input[name=username]', el).value.trim().replace(/^@/, '').toLowerCase();
    const changes = {};
    if (name !== state.me.name) changes.name = name;
    if (email !== state.me.email) changes.email = email;
    if (username !== state.me.username) changes.username = username;
    if (!Object.keys(changes).length) { modal.close(); return; }
    if (!validUsername(username)) { showError(usernameHint); return; }
    if (changes.name !== undefined && name.length < 2) { showError('O nome precisa ter pelo menos 2 caracteres.'); return; }
    if (changes.email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showError('Informe um e-mail válido.'); return; }
    await busy(e.currentTarget, async () => {
      try {
        const user = await api.updateMe(changes); // PATCH /api/users/me
        const ownPublicProfile = state.view === 'usuario' && state.member?.profile?.id === user.id;
        setMe(user);
        if (ownPublicProfile) location.hash = `#/u/${encodeURIComponent(user.username)}`;
        toast('Perfil atualizado.');
        modal.close();
      } catch (error) {
        if (error.status === 401) return;
        showError(error.message);
      }
    });
  });
}

/* =============================== MODAIS INFORMATIVOS =============================== */
function openBreathe() {
  const modal = openModal({
    title: 'Uma pausa para respirar',
    body: `<div class="breathe"><div class="breathe-circle" data-circle>Prepare-se</div>
      <p class="muted" data-hint style="text-align:center">Acompanhe o círculo: inspire quando ele crescer, expire quando diminuir.</p>
      <p class="small muted" data-cycles>Ciclo 0 de 5</p></div>`,
    footer: '<button class="btn btn-soft" data-close>Encerrar</button>',
    onClose: () => clearInterval(timer),
  });
  const circle = $('[data-circle]', modal.el);
  const cycles = $('[data-cycles]', modal.el);
  let phase = 0;
  let count = 0;
  const step = () => {
    if (phase % 2 === 0) {
      count += 1;
      if (count > 5) { clearInterval(timer); circle.classList.remove('in'); circle.textContent = 'Muito bem ✓'; cycles.textContent = 'Pausa concluída. Volte quando quiser.'; return; }
      circle.classList.add('in'); circle.textContent = 'Inspire…'; cycles.textContent = `Ciclo ${count} de 5`;
    } else { circle.classList.remove('in'); circle.textContent = 'Expire…'; }
    phase += 1;
  };
  const timer = setInterval(step, 4000);
  setTimeout(step, 600);
}

function openAbout() {
  openModal({
    title: 'Sobre o Fitinity Community',
    body: `<p>Comunidade para compartilhar treinos, conquistas e momentos de bem-estar.</p>
      <p class="muted small">Este front-end em HTML, CSS e JavaScript consome a API REST do projeto: cadastro e login com JWT, perfil com foto,
      publicações com imagem, curtidas e comentários. A documentação interativa dos endpoints está no Swagger.</p>
      <a class="btn btn-soft" href="/docs" target="_blank" rel="noopener">${icon('code')}Abrir documentação da API</a>`,
  });
}

function openPrivacy() {
  openModal({
    title: 'Privacidade',
    body: `<ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:8px">
      <li>Seu e-mail fica na área privada da conta. Busca, perfis da comunidade, posts e comentários mostram seu nome e @usuário, sem e-mail.</li>
      <li>Sua senha é armazenada no servidor somente como hash bcrypt.</li>
      <li>O token de acesso (JWT) fica neste navegador e expira automaticamente; ao sair, ele é apagado.</li>
      <li>Textos de publicações e comentários são acessíveis aos membros autenticados. As imagens enviadas, incluindo avatares, têm URLs públicas.</li>
      <li>Itens salvos e o contador de água ficam apenas neste navegador.</li></ul>`,
  });
}

/* =============================== ERROS =============================== */
function handleError(error) {
  if (error.status === 401) return; // tratado pelo onUnauthorized
  toast(error.message || 'Algo deu errado.', 'error');
}

/* =============================== ROTEAMENTO =============================== */
function route() {
  if (!state.me) return;
  const [, name = 'feed', param] = location.hash.match(/^#\/([^/]*)\/?(.*)$/) ?? [];
  if (name === 'post' && /^\d+$/.test(param)) {
    if (!$('#view').children.length) { state.view = 'feed'; state.tab = 'community'; renderView(); }
    openPostDetail(Number(param), { fromRoute: true });
    return;
  }
  closeAllModals();
  state.people.request += 1;
  if (name === 'u') {
    let username;
    try { username = decodeURIComponent(param).toLowerCase(); } catch { username = ''; }
    if (!validUsername(username)) { location.hash = '#/pessoas'; return; }
    state.view = 'usuario';
    state.member = { username, profile: null, posts: [], page: 0, totalPages: 1, loading: false, error: '' };
    state.category = 'all'; state.search = ''; $('#search-input').value = '';
    renderView();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  state.member = null;
  state.view = VIEWS[name] && name !== 'usuario' ? name : 'feed';
  state.search = ''; state.category = 'all'; $('#search-input').value = '';
  if (VIEWS[state.view].tab) state.tab = VIEWS[state.view].tab;
  renderView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* =============================== EVENTOS GLOBAIS =============================== */
document.addEventListener('click', async (e) => {
  const target = e.target.closest('[data-action]');
  if (!e.target.closest('.post-menu, .user-menu')) closeMenus();
  if (!target) return;
  const action = target.dataset.action;
  const postEl = target.closest('[data-post-id]');
  const postId = postEl ? Number(postEl.dataset.postId) : Number(target.dataset.id);
  if (target.closest('.post-menu .dropdown') && action !== 'post-menu') closeMenus();

  switch (action) {
    case 'toggle-password': {
      const input = target.parentElement.querySelector('input');
      input.type = input.type === 'password' ? 'text' : 'password';
      target.setAttribute('aria-label', input.type === 'password' ? 'Mostrar senha' : 'Ocultar senha');
      break;
    }
    case 'new-post': openPostEditor(null, { pickImage: !!target.dataset.pickImage }); break;
    case 'post-menu': openPostMenu(target); break;
    case 'edit-post': { const post = cache.get(postId); if (post) openPostEditor(post); break; }
    case 'delete-post': deletePost(postId); break;
    case 'open-post': openPostDetail(postId); break;
    case 'like': toggleLike(postId); break;
    case 'save': toggleSave(postId); break;
    case 'share': share(postId); break;
    case 'toggle-comments': toggleComments(postEl); break;
    case 'more-comments': {
      const page = Number(target.dataset.page);
      target.textContent = 'Carregando…';
      loadComments(postEl, page);
      break;
    }
    case 'edit-comment': startEditComment(target.closest('.comment')); break;
    case 'cancel-edit-comment': {
      const el = target.closest('.comment');
      el.outerHTML = renderComment(commentCache.get(Number(el.dataset.commentId)));
      break;
    }
    case 'delete-comment': deleteComment(target.closest('.comment')); break;
    case 'cat':
      state.category = target.dataset.cat;
      $$('.cat').forEach((b) => { const on = b.dataset.cat === state.category; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on); });
      renderCurrentList();
      break;
    case 'tab':
      state.tab = target.dataset.tab;
      $$('.tab[data-tab]').forEach((b) => { const on = b.dataset.tab === state.tab; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on); });
      renderCurrentList();
      break;
    case 'sort':
      state.sort = state.sort === 'recent' ? 'popular' : 'recent';
      $$('.sort-btn').forEach((b) => { b.innerHTML = `${icon(state.sort === 'recent' ? 'clock' : 'heart')}${state.sort === 'recent' ? 'Mais recentes' : 'Mais curtidas'}`; });
      renderCurrentList();
      break;
    case 'load-more': loadMore(target); break;
    case 'more-people': loadPeople(true); break;
    case 'more-member': loadMemberPage(true); break;
    case 'retry-member': loadMemberPage(); break;
    case 'retry':
      state.feed = { posts: [], page: 0, totalPages: 1, total: 0, loading: false };
      state.all = null;
      renderCurrentList();
      break;
    case 'change-avatar': changeAvatar(target); break;
    case 'remove-avatar': removeAvatar(); break;
    case 'edit-profile': openProfileEditor(); break;
    case 'logout': {
      closeMenus();
      const ok = await confirmDialog({ title: 'Sair da conta', message: 'Deseja encerrar sua sessão neste navegador?', confirm: 'Sair' });
      if (ok) logout();
      break;
    }
    case 'breathe': openBreathe(); break;
    case 'about': openAbout(); break;
    case 'privacy': openPrivacy(); break;
    case 'cup': setWater(Number(target.dataset.i)); break;
    default: break;
  }
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.matches('.comment-form')) { e.preventDefault(); submitComment(form); }
  else if (form.matches('.comment-edit')) { e.preventDefault(); submitEditComment(form); }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if ($('.post-menu .dropdown') || !$('#user-dropdown').hidden) closeMenus();
  else if (hasModal()) closeTopModal();
});

$('#user-pill').addEventListener('click', () => {
  const dd = $('#user-dropdown');
  const open = dd.hidden;
  closeMenus(dd);
  dd.hidden = !open;
  $('#user-pill').setAttribute('aria-expanded', String(open));
});
$('#user-dropdown').addEventListener('click', (e) => { if (e.target.closest('a,button')) closeMenus(); });

let searchTimer;
$('#search-input').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = e.target.value.trim(); renderCurrentList(); }, 200);
});

window.addEventListener('hashchange', route);

/* =============================== AUTENTICAÇÃO =============================== */
function showAuthTab(tab) {
  $$('.auth-tab').forEach((b) => { const on = b.dataset.authTab === tab; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on); });
  $('#login-form').hidden = tab !== 'login';
  $('#register-form').hidden = tab !== 'register';
  $$('.auth .form-error').forEach((p) => { p.hidden = true; });
  $(`#${tab}-form input`).focus();
}
$$('[data-auth-tab]').forEach((b) => b.addEventListener('click', () => showAuthTab(b.dataset.authTab)));

function formError(form, message) {
  const box = $('.form-error', form);
  box.textContent = message;
  box.hidden = !message;
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  if (!email || !password) { formError(form, 'Informe e-mail e senha.'); return; }
  formError(form, '');
  await busy($('button[type=submit]', form), async () => {
    try {
      const { token, user } = await api.login({ email, password }); // POST /api/auth/login
      session.set(token);
      form.reset();
      await startApp(user);
      toast(`Bem-vindo(a) de volta, ${firstName(user.name)}!`);
    } catch (error) {
      formError(form, error.message);
    }
  });
});

$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const name = form.elements.name.value.trim();
  const username = form.elements.username.value.trim().replace(/^@/, '').toLowerCase();
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  if (name.length < 2) return formError(form, 'Informe seu nome (mínimo de 2 caracteres).');
  if (!validUsername(username)) return formError(form, usernameHint);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return formError(form, 'Informe um e-mail válido.');
  if (password.length < 8) return formError(form, 'A senha deve ter pelo menos 8 caracteres.');
  if (password !== form.elements.confirm.value) return formError(form, 'As senhas não conferem.');
  formError(form, '');
  await busy($('button[type=submit]', form), async () => {
    try {
      await api.register({ name, username, email, password }); // POST /api/auth/register
      const { token, user } = await api.login({ email, password });
      session.set(token);
      form.reset();
      await startApp(user);
      toast(`Conta criada! Que bom ter você aqui, ${firstName(user.name)}.`);
    } catch (error) {
      formError(form, error.message);
    }
  });
});

function scheduleExpiry() {
  clearTimeout(expiryTimer);
  const exp = session.expiresAt();
  if (!exp) return;
  const ms = exp - Date.now();
  if (ms <= 0) return;
  expiryTimer = setTimeout(() => logout({ expired: true }), Math.min(ms, 2 ** 31 - 1));
}

async function startApp(user) {
  state.me = user;
  state.member = null; state.people.request += 1;
  state.feed = { posts: [], page: 0, totalPages: 1, total: 0, loading: false };
  state.all = null;
  state.saved = [];
  state.category = 'all';
  state.search = '';
  cache.clear();
  commentCache.clear();
  $('#search-input').value = '';
  $('#auth-view').hidden = true;
  $('#app-view').hidden = false;
  renderMe();
  renderWater();
  scheduleExpiry();
  checkHealth();
  route();
  loadAll().then(refreshSidePanels).catch(() => {});
}

function logout({ expired = false } = {}) {
  clearTimeout(expiryTimer);
  session.clear();
  state.me = null;
  state.member = null; state.people.request += 1;
  closeAllModals();
  closeMenus();
  $('#app-view').hidden = true;
  $('#auth-view').hidden = false;
  $('#view').innerHTML = '';
  showAuthTab('login');
  if (expired) formError($('#login-form'), 'Sua sessão expirou. Entre novamente para continuar.');
  else toast('Você saiu da sua conta. Até logo!');
}

onUnauthorized(() => { if (state.me) logout({ expired: true }); });

async function init() {
  $('#year').textContent = new Date().getFullYear();
  if (session.token) {
    try {
      const me = await api.me(); // GET /api/users/me valida o token salvo
      await startApp(me);
      return;
    } catch {
      session.clear();
    }
  }
  $('#auth-view').hidden = false;
  showAuthTab('login');
}

init();
