// Cliente HTTP da API Fitinity. Todas as chamadas ao backend passam por aqui.
const TOKEN_KEY = 'fitinity.token';

export class ApiRequestError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const session = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  set(token) { localStorage.setItem(TOKEN_KEY, token); },
  clear() { localStorage.removeItem(TOKEN_KEY); },
  /** Lê o campo exp do JWT (apenas para agendar o aviso de expiração; a validação real é no servidor). */
  expiresAt() {
    try {
      const payload = JSON.parse(atob(this.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      return payload.exp * 1000;
    } catch { return null; }
  },
};

let unauthorizedHandler = () => {};
export const onUnauthorized = (handler) => { unauthorizedHandler = handler; };

/**
 * Faz a requisição e devolve o JSON já desembrulhado.
 * - body FormData => multipart/form-data (o navegador define o boundary)
 * - body objeto   => application/json
 * - 204           => null
 * Erros seguem o padrão da API: { error: { code, message, details } }.
 */
async function request(method, path, body) {
  const headers = {};
  const token = session.token;
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`/api${path}`, { method, headers, body: payload });
  } catch {
    throw new ApiRequestError(0, 'NETWORK_ERROR', 'Não foi possível conectar à API. Verifique se o servidor está em execução.');
  }

  if (response.status === 204) return null;
  let json = null;
  try { json = await response.json(); } catch { /* resposta sem corpo JSON */ }

  if (!response.ok) {
    const error = json?.error ?? {};
    const failure = new ApiRequestError(
      response.status,
      error.code ?? 'HTTP_ERROR',
      error.message ?? `Erro ${response.status} ao chamar a API.`,
      error.details,
    );
    // Token ausente, inválido ou expirado em rota privada: encerra a sessão local.
    if (response.status === 401 && token && !path.startsWith('/auth/')) unauthorizedHandler(failure);
    throw failure;
  }
  return json;
}

const qs = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined)).toString();

export const api = {
  // 4.1 Cadastro e autenticação
  register: (data) => request('POST', '/auth/register', data).then((r) => r.data),
  login: (data) => request('POST', '/auth/login', data).then((r) => r.data),

  // 4.2 Perfil e upload
  me: () => request('GET', '/users/me').then((r) => r.data),
  searchUsers: (q = '', { page = 1, limit = 20 } = {}) => request('GET', `/users?${qs({ q, page, limit })}`),
  publicUser: (username) => request('GET', `/users/${encodeURIComponent(username)}`).then((r) => r.data),
  userPosts: (username, { page = 1, limit = 10 } = {}) => request('GET', `/users/${encodeURIComponent(username)}/posts?${qs({ page, limit })}`),
  updateMe: (data) => request('PATCH', '/users/me', data).then((r) => r.data),
  uploadAvatar(file) {
    const form = new FormData();
    form.append('avatar', file);
    return request('POST', '/users/me/avatar', form).then((r) => r.data);
  },
  deleteAvatar: () => request('DELETE', '/users/me/avatar'),

  // 4.3 Publicações
  listPosts: ({ page = 1, limit = 10 } = {}) => request('GET', `/posts?${qs({ page, limit })}`),
  getPost: (id) => request('GET', `/posts/${id}`).then((r) => r.data),
  createPost(content, image) {
    const form = new FormData();
    form.append('content', content);
    if (image) form.append('image', image);
    return request('POST', '/posts', form).then((r) => r.data);
  },
  /** changes: { content?, image?: File, removeImage?: boolean } */
  updatePost(id, { content, image, removeImage }) {
    if (image) {
      const form = new FormData();
      if (content !== undefined) form.append('content', content);
      form.append('image', image);
      return request('PATCH', `/posts/${id}`, form).then((r) => r.data);
    }
    const body = {};
    if (content !== undefined) body.content = content;
    if (removeImage) body.remove_image = true;
    return request('PATCH', `/posts/${id}`, body).then((r) => r.data);
  },
  deletePost: (id) => request('DELETE', `/posts/${id}`),

  // 4.4 Interações
  like: (id) => request('POST', `/posts/${id}/likes`).then((r) => r.data),
  unlike: (id) => request('DELETE', `/posts/${id}/likes`),
  listComments: (id, { page = 1, limit = 20 } = {}) => request('GET', `/posts/${id}/comments?${qs({ page, limit })}`),
  createComment: (id, content) => request('POST', `/posts/${id}/comments`, { content }).then((r) => r.data),
  updateComment: (id, content) => request('PATCH', `/comments/${id}`, { content }).then((r) => r.data),
  deleteComment: (id) => request('DELETE', `/comments/${id}`),

  async health() {
    const response = await fetch('/health');
    if (!response.ok) throw new Error('indisponível');
    return (await response.json()).data;
  },
};
