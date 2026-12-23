/*
 * nestjs-telescope: the page. Plain browser JavaScript, no build step. Every
 * recorded value is shown as text (textContent), never as HTML: requests
 * carry whatever a client sent. Mail HTML is shown only inside a sandboxed
 * iframe with scripts off.
 */
(() => {
  'use strict';

  // The page is served at /<path>/; its API is /<path>/api.
  const BASE = location.pathname.replace(/[^/]*$/, '');
  const API = `${BASE}api`;
  const TOKEN_KEY = 'nestjs-telescope.token';
  const LIVE_KEY = 'nestjs-telescope.live';
  const THEME_KEY = 'nestjs-telescope.theme';
  const POLL_MS = 4000;
  const PAGE_SIZE = 50;
  const HIDDEN = '********';
  const SVG = 'http://www.w3.org/2000/svg';

  const TYPES = [
    {
      type: 'request',
      label: 'Requests',
      path: 'requests',
      icon: 'globe',
      group: 'Activity',
    },
    {
      type: 'job',
      label: 'Jobs',
      path: 'jobs',
      icon: 'clock',
      group: 'Activity',
    },
    {
      type: 'http',
      label: 'HTTP calls',
      path: 'http',
      icon: 'send',
      group: 'Activity',
    },
    {
      type: 'exception',
      label: 'Exceptions',
      path: 'exceptions',
      icon: 'alert',
      group: 'Problems',
    },
    {
      type: 'log',
      label: 'Logs',
      path: 'logs',
      icon: 'list',
      group: 'Problems',
    },
    {
      type: 'query',
      label: 'Queries',
      path: 'queries',
      icon: 'database',
      group: 'Database',
    },
    {
      type: 'mail',
      label: 'Mail',
      path: 'mail',
      icon: 'mail',
      group: 'Messages',
    },
    {
      type: 'sms',
      label: 'SMS',
      path: 'sms',
      icon: 'message',
      group: 'Messages',
    },
    {
      type: 'notification',
      label: 'Notifications',
      path: 'notifications',
      icon: 'bell',
      group: 'Messages',
    },
  ];
  /** A label inside a sentence: "HTTP calls" keeps its capitals. */
  const lower = (label) =>
    label.replace(/^(?!HTTP|SMS)\w+/, (w) => w.toLowerCase());
  const BY_PATH = Object.fromEntries(TYPES.map((t) => [t.path, t]));
  const BY_TYPE = Object.fromEntries(TYPES.map((t) => [t.type, t]));
  /** The order of "recorded in the same request": what helps most first. */
  const RELATED_ORDER = [
    'query',
    'http',
    'exception',
    'log',
    'mail',
    'sms',
    'notification',
    'request',
    'job',
  ];

  /** The filters each list has, besides search. Area and platform options come from what was recorded. */
  const CONTROLS = {
    method: {
      label: 'Method',
      options: [
        ['', 'Any method'],
        ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => [m, m]),
      ],
    },
    status: {
      label: 'Status',
      options: [
        ['', 'Any status'],
        ['failed', 'Failed (4xx, 5xx)'],
        ['2xx', '2xx success'],
        ['3xx', '3xx redirect'],
        ['4xx', '4xx client error'],
        ['5xx', '5xx server error'],
      ],
    },
    area: { label: 'Area', facet: 'areas', options: [['', 'Any area']] },
    platform: {
      label: 'Platform',
      facet: 'platforms',
      options: [['', 'Any platform']],
    },
    minDuration: {
      label: 'Duration',
      options: [
        ['', 'Any duration'],
        ['100', '≥ 100 ms'],
        ['300', '≥ 300 ms'],
        ['1000', '≥ 1 s'],
        ['3000', '≥ 3 s'],
      ],
    },
    minQueries: {
      label: 'Queries',
      options: [
        ['', 'Any queries'],
        ['10', '≥ 10 queries'],
        ['20', '≥ 20 queries'],
        ['50', '≥ 50 queries'],
      ],
    },
  };
  const SORTS = {
    newest: 'Newest first',
    oldest: 'Oldest first',
    slowest: 'Slowest first',
    queries: 'Most queries first',
  };
  const LIST_OPTIONS = {
    request: {
      controls: [
        'method',
        'status',
        'area',
        'platform',
        'minDuration',
        'minQueries',
      ],
      sorts: ['newest', 'oldest', 'slowest', 'queries'],
    },
    job: {
      controls: ['minDuration', 'minQueries'],
      sorts: ['newest', 'oldest', 'slowest', 'queries'],
    },
    query: {
      controls: ['minDuration'],
      sorts: ['newest', 'oldest', 'slowest'],
    },
    http: {
      controls: ['method', 'status', 'minDuration'],
      sorts: ['newest', 'oldest', 'slowest'],
    },
  };
  const DEFAULT_OPTIONS = { controls: [], sorts: ['newest', 'oldest'] };
  /** Query keys the list sends to the API, as they are in the address bar. */
  const LIST_KEYS = [
    'search',
    'status',
    'method',
    'area',
    'platform',
    'actor',
    'minDuration',
    'minQueries',
    'sort',
    'batch',
  ];

  const ICONS = {
    globe: [
      'c12,12,10',
      'M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20',
      'M2 12h20',
    ],
    clock: ['c12,12,10', 'M12 6v6l4 2'],
    alert: [
      'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
      'M12 9v4',
      'M12 17h.01',
    ],
    list: [
      'M8 6h13',
      'M8 12h13',
      'M8 18h13',
      'M3 6h.01',
      'M3 12h.01',
      'M3 18h.01',
    ],
    database: [
      'M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0',
      'M3 5v14a9 3 0 0 0 18 0V5',
      'M3 12a9 3 0 0 0 18 0',
    ],
    mail: [
      'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
      'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7',
    ],
    message: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
    bell: [
      'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9',
      'M10.3 21a1.94 1.94 0 0 0 3.4 0',
    ],
    back: ['m12 19-7-7 7-7', 'M19 12H5'],
    sun: [
      'c12,12,4',
      'M12 2v2',
      'M12 20v2',
      'm4.93 4.93 1.41 1.41',
      'm17.66 17.66 1.41 1.41',
      'M2 12h2',
      'M20 12h2',
      'm6.34 17.66-1.41 1.41',
      'm19.07 4.93-1.41 1.41',
    ],
    moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
    trash: [
      'M3 6h18',
      'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6',
      'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2',
    ],
    logout: [
      'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4',
      'm16 17 5-5-5-5',
      'M21 12H9',
    ],
    repeat: [
      'm17 2 4 4-4 4',
      'M3 11v-1a4 4 0 0 1 4-4h14',
      'm7 22-4-4 4-4',
      'M21 13v1a4 4 0 0 1-4 4H3',
    ],
    terminal: ['m4 17 6-6-6-6', 'M12 19h8'],
    send: ['M7 17 17 7', 'M7 7h10v10'],
    x: ['M18 6 6 18', 'm6 6 12 12'],
    search: ['c11,11,8', 'm21 21-4.3-4.3'],
    left: ['m15 18-6-6 6-6'],
    right: ['m9 18 6-6-6-6'],
    user: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', 'c12,7,4'],
    inbox: [
      'M22 12h-6l-2 3h-4l-2-3H2',
      'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
    ],
    lock: [
      'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z',
      'M7 11V7a5 5 0 0 1 10 0v4',
    ],
  };

  const root = document.getElementById('app');
  let pollTimer = null;
  let view = 0; // bumped on every navigation, so late responses are dropped
  let settings = {
    appName: null,
    backLink: null,
    pruneHours: null,
    slowQueryMs: 100,
    auth: { basic: false, token: false, localOnly: true },
  };
  let facets = { areas: [], platforms: [] };

  // ---------- DOM helpers ----------

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(
        child instanceof Node ? child : document.createTextNode(String(child)),
      );
    }
    return node;
  }

  /** A line icon; `c<x>,<y>,<r>` is a circle, anything else a path. */
  function icon(name, cls = 'icon') {
    const svg = document.createElementNS(SVG, 'svg');
    for (const [key, value] of Object.entries({
      viewBox: '0 0 24 24',
      class: cls,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    }))
      svg.setAttribute(key, value);
    for (const shape of ICONS[name] || []) {
      const circle = /^c([\d.]+),([\d.]+),([\d.]+)$/.exec(shape);
      const node = document.createElementNS(SVG, circle ? 'circle' : 'path');
      if (circle) {
        node.setAttribute('cx', circle[1]);
        node.setAttribute('cy', circle[2]);
        node.setAttribute('r', circle[3]);
      } else {
        node.setAttribute('d', shape);
      }
      svg.append(node);
    }
    return svg;
  }

  /** Like replaceChildren, but skips null and false instead of printing them. */
  const fill = (node, ...children) =>
    node.replaceChildren(
      ...children
        .flat(Infinity)
        .filter(
          (child) => child !== null && child !== undefined && child !== false,
        ),
    );

  const mount = (...nodes) => {
    root.className = '';
    fill(root, ...nodes);
  };

  const stop = (fn) => (event) => {
    event.stopPropagation();
    fn(event);
  };

  function toast(message) {
    const node = h('div', { class: 'toast', role: 'status' }, message);
    document.body.append(node);
    setTimeout(() => node.remove(), 1800);
  }

  async function copy(text, done = 'Copied') {
    try {
      await navigator.clipboard.writeText(text);
      toast(done);
    } catch {
      toast('Copy failed: the browser refused the clipboard');
    }
  }

  const title = () =>
    settings.appName ? `${settings.appName} Telescope` : 'Telescope';
  const brand = () =>
    h(
      'span',
      { class: 'brand' },
      h('img', { src: 'favicon.svg', alt: '' }),
      title(),
    );

  // ---------- Theme ----------

  function theme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
    return matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }
  const applyTheme = () => (document.documentElement.dataset.theme = theme());

  // ---------- Session ----------

  const token = () => localStorage.getItem(TOKEN_KEY);
  const isLive = () => localStorage.getItem(LIVE_KEY) !== 'off';

  /**
   * Your app can open Telescope as /telescope/#token=<its session token>.
   * The part after # never reaches a server; it is taken from the address
   * bar at once, so it doesn't stay in the history either.
   */
  function takeHandedToken() {
    const match = /^#token=([^&]+)/.exec(location.hash);
    if (!match) return;
    localStorage.setItem(TOKEN_KEY, decodeURIComponent(match[1]));
    history.replaceState(null, '', `${location.pathname}#/requests`);
  }

  async function loadSettings() {
    try {
      const { data } = await api('/settings', { public: true });
      settings = { ...settings, ...data };
      document.title = title();
    } catch {
      // the page works without them
    }
  }

  async function loadFacets() {
    try {
      const { data } = await api('/facets');
      facets = data;
    } catch {
      // the filters show without these options
    }
  }

  const backUrl = () =>
    settings.backLink && /^(https?:\/\/|\/)/.test(settings.backLink.url)
      ? settings.backLink.url
      : null;

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  async function api(path, options = {}) {
    const headers = { Accept: 'application/json' };
    if (token()) headers.Authorization = `Bearer ${token()}`;
    const res = await fetch(API + path, {
      ...options,
      headers,
      credentials: 'same-origin',
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (res.status === 401 && !options.public) {
      renderSignIn();
      throw new ApiError(401, 'Sign in to open Telescope.');
    }
    if (!res.ok) {
      throw new ApiError(
        res.status,
        (body && body.message) || `Request failed (${res.status})`,
      );
    }
    return body;
  }

  // ---------- Formatting ----------

  function ago(iso) {
    const seconds = Math.max(
      0,
      Math.round((Date.now() - new Date(iso).getTime()) / 1000),
    );
    if (seconds < 5) return 'just now';
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
  }

  /** "12s ago", kept fresh by the ticker below; the full time on hover. */
  const when = (iso) =>
    h(
      'span',
      {
        title: new Date(iso).toLocaleString(),
        class: 'muted',
        'data-ago': iso,
      },
      ago(iso),
    );

  setInterval(() => {
    for (const node of document.querySelectorAll('[data-ago]'))
      node.textContent = ago(node.dataset.ago);
  }, 15000);

  const number = (n) => (typeof n === 'number' ? n.toLocaleString() : '—');
  const capital = (text) =>
    String(text).charAt(0).toUpperCase() + String(text).slice(1);

  function duration(ms) {
    if (typeof ms !== 'number') return '—';
    if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
    return `${ms < 10 ? ms.toFixed(2) : Math.round(ms)} ms`;
  }

  /** Slow requests and jobs stand out: 300 ms amber, 1 s red. */
  function durationOf(ms, { slowAt = 300, verySlowAt = 1000 } = {}) {
    const tone =
      typeof ms !== 'number'
        ? ''
        : ms >= verySlowAt
          ? 'red'
          : ms >= slowAt
            ? 'amber'
            : '';
    return h('span', { class: `dur ${tone}` }, duration(ms));
  }

  const queryDuration = (ms) =>
    durationOf(ms, {
      slowAt: settings.slowQueryMs,
      verySlowAt: settings.slowQueryMs * 5,
    });

  function queriesOf(count) {
    if (typeof count !== 'number') return h('span', { class: 'muted' }, '—');
    const tone = count >= 50 ? 'red' : count >= 20 ? 'amber' : '';
    return h('span', { class: `dur ${tone}` }, number(count));
  }

  const statusTone = (status) =>
    status >= 500
      ? 'red'
      : status >= 400
        ? 'amber'
        : status >= 300
          ? 'blue'
          : 'green';

  function statusBadge(status, onFilter) {
    if (typeof status !== 'number') return h('span', { class: 'badge' }, '—');
    if (!onFilter)
      return h('span', { class: `badge ${statusTone(status)}` }, status);
    return h(
      'button',
      {
        type: 'button',
        class: `badge ${statusTone(status)}`,
        title: `Show only ${status} responses`,
        onclick: stop(() => onFilter(String(status))),
      },
      status,
    );
  }

  const methodBadge = (method) =>
    h('span', { class: `method ${method || ''}` }, method || '—');

  function levelBadge(level) {
    const tone =
      { error: 'red', fatal: 'red', warn: 'amber', log: 'blue' }[level] || '';
    return h(
      'span',
      { class: `badge ${tone}` },
      String(level || 'log').toUpperCase(),
    );
  }

  /** An HTTP call's status, or why it got none. */
  const callStatus = (status, error, onFilter) =>
    typeof status !== 'number' && error
      ? h('span', { class: 'badge red', title: error }, 'No response')
      : statusBadge(status, onFilter);

  const jobBadge = (status) =>
    status === 'failed'
      ? h('span', { class: 'badge red' }, 'Failed')
      : h('span', { class: 'badge green' }, 'Done');

  function actorText(actor) {
    if (!actor || typeof actor !== 'object') return 'Guest';
    return actor.label || `${actor.type} #${actor.id}`;
  }

  const actorKey = (actor) =>
    actor && actor.type && actor.id !== null && actor.id !== undefined
      ? `${actor.type}:${actor.id}`
      : null;

  function actorCell(actor, onFilter) {
    const key = actorKey(actor);
    if (!key || !onFilter)
      return h('span', { class: actor ? '' : 'muted' }, actorText(actor));
    return h(
      'button',
      {
        type: 'button',
        class: 'who-link',
        title: `Show only requests by ${actorText(actor)}`,
        onclick: stop(() => onFilter(key)),
      },
      actorText(actor),
      actor.label
        ? h('span', { class: 'sub' }, `${actor.type} #${actor.id}`)
        : null,
    );
  }

  const clientText = (client) =>
    client && client.platform
      ? `${client.platform}${client.version ? ` ${client.version}` : ''}`
      : null;

  function sourceCell(area, client) {
    const label = clientText(client);
    if (!area && !label) return h('span', { class: 'muted' }, '—');
    return h(
      'span',
      null,
      area ? capital(area) : label,
      area && label ? h('span', { class: 'sub' }, label) : null,
    );
  }

  // JSON with syntax colours, built from text nodes only.
  const JSON_TOKEN =
    /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false)\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

  function codeBlock(value, { json = true } = {}) {
    const text = json
      ? (JSON.stringify(value, null, 2) ?? 'null')
      : String(value ?? '');
    const pre = h('pre', { class: 'code' });
    if (json) {
      let last = 0;
      for (const match of text.matchAll(JSON_TOKEN)) {
        if (match.index > last) pre.append(text.slice(last, match.index));
        const part = match[0];
        const tone = part.startsWith('"')
          ? match[2]
            ? 'k'
            : 's'
          : part === 'true' || part === 'false'
            ? 'b'
            : part === 'null'
              ? 'z'
              : 'n';
        pre.append(h('span', { class: tone }, part));
        last = match.index + part.length;
      }
      pre.append(text.slice(last));
    } else {
      pre.textContent = text;
    }
    return h(
      'div',
      { class: 'code-wrap' },
      pre,
      h(
        'button',
        { class: 'btn small copy', type: 'button', onclick: () => copy(text) },
        'Copy',
      ),
    );
  }

  function panel(heading, ...body) {
    return h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, heading)),
      body,
    );
  }

  function stats(items) {
    return h(
      'section',
      { class: 'panel' },
      h(
        'div',
        { class: 'stats' },
        items
          .filter(Boolean)
          .map(([label, value]) =>
            h(
              'div',
              { class: 'stat' },
              h('div', { class: 'label' }, label),
              h(
                'div',
                { class: 'value' },
                value === null || value === undefined || value === ''
                  ? '—'
                  : value,
              ),
            ),
          ),
      ),
    );
  }

  function emptyRow(heading, hint, iconName = 'inbox') {
    return h(
      'tr',
      null,
      h(
        'td',
        { colspan: 20, class: 'empty' },
        icon(iconName),
        h('strong', null, heading),
        hint ? h('div', null, hint) : null,
      ),
    );
  }

  const skeletonRows = (columns) =>
    Array.from({ length: 6 }, () =>
      h(
        'tr',
        { class: 'skeleton' },
        Array.from({ length: columns }, () => h('td', null, h('span'))),
      ),
    );

  // ---------- Columns of each list ----------

  /**
   * [heading, cell(entry, context), class]. The context has the list's
   * filter setter (a status or an account can be clicked to filter by it)
   * and, for queries in a request, how often each statement ran.
   */
  const COLUMNS = {
    request: [
      ['Method', (e) => methodBadge(e.method || e.preview.method), 'nowrap'],
      [
        'Path',
        (e) =>
          h(
            'span',
            { title: e.preview.route ? `Route: ${e.preview.route}` : null },
            e.preview.uri,
          ),
        'mono wrap',
      ],
      [
        'Status',
        (e, ctx) =>
          statusBadge(
            e.status,
            ctx.filter && ((value) => ctx.filter({ status: value })),
          ),
        'nowrap',
      ],
      [
        'Duration',
        (e) => durationOf(e.durationMs ?? e.preview.durationMs),
        'num',
      ],
      ['Queries', (e) => queriesOf(e.queryCount), 'num'],
      ['Source', (e) => sourceCell(e.area, e.preview.client), 'nowrap'],
      [
        'Who',
        (e, ctx) =>
          actorCell(
            e.preview.actor,
            ctx.filter && ((value) => ctx.filter({ actor: value })),
          ),
        'nowrap',
      ],
    ],
    job: [
      ['Job', (e) => e.preview.name, 'mono'],
      ['Status', (e) => jobBadge(e.preview.status), 'nowrap'],
      [
        'Error',
        (e) =>
          e.preview.error
            ? h('div', { class: 'truncate' }, e.preview.error)
            : h('span', { class: 'muted' }, '—'),
      ],
      ['Duration', (e) => durationOf(e.durationMs), 'num'],
      ['Queries', (e) => queriesOf(e.queryCount), 'num'],
    ],
    exception: [
      [
        'Exception',
        (e) =>
          h(
            'div',
            null,
            h('strong', null, e.preview.class),
            h('div', { class: 'truncate' }, e.preview.message),
          ),
      ],
      ['Where', (e) => e.preview.location, 'mono wrap muted'],
    ],
    query: [
      ['Query', (e) => h('div', { class: 'truncate' }, e.summary), 'mono'],
      [
        'Duration',
        (e) => queryDuration(e.durationMs ?? e.preview.durationMs),
        'num',
      ],
      [
        '',
        (e, ctx) => {
          const times = ctx.repeats ? ctx.repeats.get(fingerprintOf(e)) : 0;
          return [
            times > 1
              ? h(
                  'span',
                  {
                    class: 'badge amber',
                    title:
                      'The same statement ran this many times in the request',
                  },
                  icon('repeat'),
                  `×${times}`,
                )
              : null,
            e.preview.error
              ? h('span', { class: 'badge red' }, 'Failed')
              : e.preview.slow
                ? h('span', { class: 'badge amber' }, 'Slow')
                : null,
          ];
        },
        'nowrap',
      ],
    ],
    http: [
      ['Method', (e) => methodBadge(e.method || e.preview.method), 'nowrap'],
      [
        'URL',
        (e) => h('div', { class: 'truncate' }, e.preview.url || e.summary),
        'mono',
      ],
      [
        'Status',
        (e, ctx) =>
          callStatus(
            e.status,
            e.preview.error,
            ctx.filter && ((value) => ctx.filter({ status: value })),
          ),
        'nowrap',
      ],
      [
        'Duration',
        (e) => durationOf(e.durationMs ?? e.preview.durationMs),
        'num',
      ],
    ],
    mail: [
      ['To', (e) => e.preview.to, 'nowrap'],
      ['Subject', (e) => e.preview.subject],
      [
        '',
        (e) =>
          e.preview.error ? h('span', { class: 'badge red' }, 'Failed') : null,
        'nowrap',
      ],
    ],
    sms: [
      ['To', (e) => e.preview.to, 'mono nowrap'],
      [
        'Message',
        (e) =>
          h('div', { class: 'truncate' }, e.summary.replace(/^[^:]*:\s*/, '')),
      ],
      [
        '',
        (e) =>
          e.preview.error ? h('span', { class: 'badge red' }, 'Failed') : null,
        'nowrap',
      ],
    ],
    notification: [
      ['To', (e) => e.preview.to, 'nowrap'],
      ['Type', (e) => e.preview.type, 'mono'],
      [
        'Channel',
        (e) => e.preview.channel || h('span', { class: 'muted' }, '—'),
        'nowrap',
      ],
    ],
    log: [
      ['Level', (e) => levelBadge(e.preview.level), 'nowrap'],
      [
        'Message',
        (e) =>
          h('div', { class: 'truncate' }, e.summary.replace(/^\w+\s+/, '')),
      ],
    ],
  };

  const fingerprintOf = (entry) => entry.preview.fingerprint || entry.summary;

  function row(entry, ctx = {}) {
    const columns = COLUMNS[entry.type] || [['Summary', (e) => e.summary]];
    const open = () => (location.hash = `#/entries/${entry.id}`);
    return h(
      'tr',
      {
        class: `link${ctx.fresh ? ' fresh' : ''}`,
        tabindex: '0',
        onclick: open,
        onkeydown: (event) => {
          if (event.key === 'Enter') open();
        },
      },
      columns.map(([, cell, cls]) =>
        h('td', { class: cls || '' }, cell(entry, ctx)),
      ),
      h('td', { class: 'nowrap num' }, when(entry.createdAt)),
    );
  }

  function head(type) {
    const columns = COLUMNS[type] || [['Summary']];
    return h(
      'thead',
      null,
      h(
        'tr',
        null,
        columns.map(([label, , cls]) =>
          h('th', { class: cls && cls.includes('num') ? 'num' : '' }, label),
        ),
        h('th', { class: 'num' }, 'Happened'),
      ),
    );
  }

  // ---------- Layout ----------

  function shell(activeType, content) {
    const live = h(
      'button',
      {
        type: 'button',
        class: `live${isLive() ? ' on' : ''}`,
        title:
          'Show new entries as they happen (on the first page, newest first)',
        role: 'switch',
        'aria-checked': String(isLive()),
        onclick: () => {
          localStorage.setItem(LIVE_KEY, isLive() ? 'off' : 'on');
          route();
        },
      },
      h('span', { class: 'dot' }),
      isLive() ? 'Live' : 'Paused',
    );

    const nav = h(
      'nav',
      { class: 'nav' },
      [...new Set(TYPES.map((t) => t.group))].map((group) =>
        h(
          'div',
          { class: 'nav-group' },
          h('h3', null, group),
          TYPES.filter((t) => t.group === group).map((t) =>
            h(
              'a',
              {
                href: `#/${t.path}`,
                class: t.type === activeType ? 'active' : '',
                'data-type': t.type,
              },
              icon(t.icon),
              h('span', { class: 'label' }, t.label),
              h('span', { class: 'count' }, ''),
            ),
          ),
        ),
      ),
    );

    const back = backUrl();
    const shellNode = h(
      'div',
      { class: 'shell' },
      h(
        'header',
        { class: 'topbar' },
        h('a', { href: '#/requests', class: 'brand-link' }, brand()),
        back
          ? h(
              'a',
              { class: 'btn ghost small', href: back },
              icon('back'),
              settings.backLink.label,
            )
          : null,
        h('span', { class: 'spacer' }),
        live,
        h('span', { class: 'divider' }),
        h(
          'button',
          {
            class: 'btn ghost icon-only',
            type: 'button',
            title: theme() === 'dark' ? 'Light theme' : 'Dark theme',
            'aria-label': 'Switch theme',
            onclick: () => {
              localStorage.setItem(
                THEME_KEY,
                theme() === 'dark' ? 'light' : 'dark',
              );
              applyTheme();
              route();
            },
          },
          icon(theme() === 'dark' ? 'sun' : 'moon'),
        ),
        h(
          'button',
          {
            class: 'btn ghost small hide-sm',
            type: 'button',
            title: 'Delete every recorded entry',
            onclick: async () => {
              if (
                !confirm('Delete every recorded entry? This cannot be undone.')
              )
                return;
              const { message } = await api('/entries', { method: 'DELETE' });
              toast(message || 'Cleared');
              route();
            },
          },
          icon('trash'),
          'Clear all',
        ),
        token()
          ? h(
              'button',
              {
                class: 'btn ghost small',
                type: 'button',
                title: 'Forget the access token in this browser',
                onclick: () => {
                  localStorage.removeItem(TOKEN_KEY);
                  renderSignIn();
                },
              },
              icon('logout'),
              h('span', { class: 'hide-sm' }, 'Sign out'),
            )
          : null,
      ),
      h(
        'aside',
        { class: 'sidebar' },
        nav,
        h(
          'div',
          { class: 'sidebar-foot' },
          settings.pruneHours
            ? h('span', null, `Entries are kept ${settings.pruneHours} h.`)
            : null,
          h('span', null, `Queries from ${settings.slowQueryMs} ms are slow.`),
          h('span', null, 'Press ', h('kbd', null, '/'), ' to search.'),
        ),
      ),
      h('main', { class: 'main' }, content),
    );
    mount(shellNode);
    loadCounts(nav);
    return shellNode;
  }

  async function loadCounts(nav) {
    try {
      const { data } = await api('/counts');
      for (const link of nav.querySelectorAll('a')) {
        const count = data[link.dataset.type] || 0;
        const badge = link.querySelector('.count');
        badge.textContent = count ? count.toLocaleString() : '';
        badge.classList.toggle(
          'alarm',
          link.dataset.type === 'exception' && count > 0,
        );
      }
    } catch {
      // the counts are a nicety; the list shows the real error
    }
  }

  const refreshCounts = () => {
    const nav = root.querySelector('.nav');
    if (nav) loadCounts(nav);
  };

  // ---------- Sign in ----------

  function renderSignIn() {
    stopPolling();
    view++;
    const back = backUrl();
    const ways = [];
    if (settings.auth.basic) {
      ways.push(
        h(
          'a',
          { class: 'btn primary', href: `${BASE}login` },
          icon('lock'),
          'Sign in with username and password',
        ),
      );
    }
    if (settings.auth.token) {
      const field = h('input', {
        class: 'input',
        type: 'password',
        id: 'token',
        autocomplete: 'off',
        placeholder: 'Paste an access token',
        required: true,
      });
      ways.push(
        h(
          'form',
          {
            class: 'token-form',
            onsubmit: (event) => {
              event.preventDefault();
              localStorage.setItem(TOKEN_KEY, field.value.trim());
              route();
            },
          },
          h(
            'p',
            null,
            'Open Telescope from your app, or use an access token that may open it.',
          ),
          h(
            'div',
            { class: 'field' },
            h('label', { for: 'token' }, 'Access token'),
            field,
          ),
          h(
            'button',
            { class: 'btn primary', type: 'submit' },
            'Open Telescope',
          ),
        ),
      );
    }
    if (settings.auth.localOnly) {
      ways.push(
        h(
          'p',
          null,
          'Telescope only opens on the machine it runs on. To open it from anywhere else, set ',
          h('code', null, 'TELESCOPE_USERNAME'),
          ' and ',
          h('code', null, 'TELESCOPE_PASSWORD'),
          ', or give the module an ',
          h('code', null, 'authorize'),
          ' check.',
        ),
      );
    }
    mount(
      h(
        'div',
        { class: 'center' },
        h(
          'div',
          { class: 'card-box' },
          brand(),
          h('h1', null, token() ? 'Not allowed' : 'Sign in'),
          token()
            ? h(
                'div',
                { class: 'alert' },
                'This access token may not open Telescope.',
              )
            : null,
          ways,
          back
            ? h(
                'div',
                { class: 'back' },
                h('a', { href: back }, icon('back'), settings.backLink.label),
              )
            : null,
        ),
      ),
    );
  }

  // ---------- Lists ----------

  function listUrl(type, params, page) {
    const query = new URLSearchParams({
      type: type.type,
      take: String(PAGE_SIZE),
      page: String(page),
    });
    for (const key of LIST_KEYS) {
      if (params.get(key)) query.set(key, params.get(key));
    }
    return `/entries?${query}`;
  }

  /** The list's address with some filters changed, back on page 1. */
  function listHref(type, params, changes = {}) {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === undefined || value === '')
        next.delete(key);
      else next.set(key, String(value));
    }
    const query = next.toString();
    return `#/${type.path}${query ? `?${query}` : ''}`;
  }

  function controlOptions(key, value) {
    const control = CONTROLS[key];
    const options = control.facet
      ? [
          ...control.options,
          ...(facets[control.facet] || []).map((item) => [item, capital(item)]),
        ]
      : control.options;
    return options.some(([option]) => option === value)
      ? options
      : [...options, [value, value]];
  }

  function filterBar(type, params, go) {
    const options = LIST_OPTIONS[type.type] || DEFAULT_OPTIONS;
    const search = h('input', {
      class: 'input',
      type: 'search',
      name: 'search',
      placeholder: `Search ${lower(type.label)}…`,
      value: params.get('search') || '',
      'aria-label': 'Search',
    });
    const selects = options.controls
      // area and platform only show once something was recorded with one
      .filter(
        (key) =>
          !CONTROLS[key].facet ||
          (facets[CONTROLS[key].facet] || []).length ||
          params.get(key),
      )
      .map((key) => {
        const value = params.get(key) || '';
        return h(
          'select',
          {
            class: `input${value ? ' set' : ''}`,
            name: key,
            'aria-label': CONTROLS[key].label,
            onchange: (event) => go({ [key]: event.target.value }),
          },
          controlOptions(key, value).map(([option, label]) =>
            h('option', { value: option, selected: option === value }, label),
          ),
        );
      });
    const sort =
      options.sorts.length > 1
        ? h(
            'select',
            {
              class: 'input',
              name: 'sort',
              'aria-label': 'Sort',
              onchange: (event) =>
                go({
                  sort:
                    event.target.value === 'newest' ? '' : event.target.value,
                }),
            },
            options.sorts.map((key) =>
              h(
                'option',
                {
                  value: key,
                  selected: (params.get('sort') || 'newest') === key,
                },
                SORTS[key],
              ),
            ),
          )
        : null;
    return h(
      'form',
      {
        class: 'filters',
        role: 'search',
        onsubmit: (event) => {
          event.preventDefault();
          go({ search: search.value.trim() });
        },
      },
      h('label', { class: 'search' }, icon('search'), search),
      selects,
      h('span', { class: 'spacer' }),
      sort,
    );
  }

  /** The active filters that have no control of their own, each removable. */
  function chipsRow(params, go) {
    const chips = [];
    const add = (key, label) =>
      chips.push(
        h(
          'span',
          { class: 'chip' },
          label,
          h(
            'button',
            {
              type: 'button',
              'aria-label': `Remove ${label}`,
              onclick: () => go({ [key]: '' }),
            },
            icon('x'),
          ),
        ),
      );
    if (params.get('search')) add('search', `Search: ${params.get('search')}`);
    if (params.get('actor'))
      add('actor', `By ${params.get('actor').replace(':', ' #')}`);
    if (params.get('batch')) add('batch', 'One request');
    if (/^\d{3}$/.test(params.get('status') || ''))
      add('status', `Status ${params.get('status')}`);
    const any = LIST_KEYS.some((key) => key !== 'sort' && params.get(key));
    if (!chips.length && !any) return null;
    return h(
      'div',
      { class: 'chips' },
      chips,
      any
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn link small',
              onclick: () =>
                go(Object.fromEntries(LIST_KEYS.map((key) => [key, '']))),
            },
            'Clear filters',
          )
        : null,
    );
  }

  async function renderList(type, params) {
    if (type.type === 'exception' && params.get('view') !== 'all')
      return renderExceptionGroups(type);
    const current = ++view;
    if (type.type === 'request') await loadFacets();
    if (current !== view) return undefined;
    const page = Math.max(1, Number(params.get('page')) || 1);
    const sort = params.get('sort') || 'newest';
    const go = (changes) => (location.hash = listHref(type, params, changes));
    const filtered = LIST_KEYS.some((key) => key !== 'sort' && params.get(key));
    const columns = (COLUMNS[type.type] || [[]]).length + 1;

    const total = h('span', { class: 'total' });
    const tbody = h('tbody', null, skeletonRows(columns));
    const pager = h('div', { class: 'pager', hidden: true });
    shell(
      type.type,
      h(
        'section',
        { class: 'panel' },
        h(
          'div',
          { class: 'panel-head' },
          h('h2', null, icon(type.icon), type.label),
          total,
          h('span', { class: 'spacer' }),
          type.type === 'exception' ? exceptionViews('all') : null,
        ),
        filterBar(type, params, go),
        chipsRow(params, go),
        h('table', null, head(type.type), tbody),
        pager,
      ),
    );

    const shown = new Set();
    const ctx = { filter: type.type === 'request' ? go : null };
    const showTotal = (count) =>
      (total.textContent = `${count.toLocaleString()} ${count === 1 ? 'entry' : 'entries'}`);

    const showPage = (data) => {
      showTotal(data.total);
      if (!data.entries.length) {
        fill(
          tbody,
          filtered
            ? emptyRow(
                `No ${lower(type.label)} match these filters.`,
                'Try fewer filters, or clear them.',
                'search',
              )
            : emptyRow(
                `No ${lower(type.label)} recorded yet.`,
                emptyHint(type),
                type.icon,
              ),
        );
      } else {
        fill(
          tbody,
          data.entries.map((entry) => {
            shown.add(entry.id);
            return row(entry, ctx);
          }),
        );
      }
      const from = (data.page - 1) * data.take + 1;
      const to = from + data.entries.length - 1;
      pager.hidden = data.total <= data.take && data.page === 1;
      fill(
        pager,
        h(
          'span',
          null,
          data.entries.length
            ? `${from.toLocaleString()}–${to.toLocaleString()} of ${data.total.toLocaleString()}`
            : '',
        ),
        h('span', { class: 'spacer' }),
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            disabled: data.page <= 1,
            onclick: () => go({ page: data.page - 1 > 1 ? data.page - 1 : '' }),
          },
          icon('left'),
          sort === 'newest' ? 'Newer' : 'Previous',
        ),
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            disabled: !data.hasMore,
            onclick: () => go({ page: data.page + 1 }),
          },
          sort === 'newest' ? 'Older' : 'Next',
          icon('right'),
        ),
      );
    };

    api(listUrl(type, params, page))
      .then((body) => {
        if (current === view) showPage(body.data);
      })
      .catch((error) => {
        if (current === view && error.status !== 401)
          fill(
            tbody,
            emptyRow('Could not load the entries.', error.message, 'alert'),
          );
      });

    // New entries appear on top only where they belong: page 1, newest first.
    if (page !== 1 || sort !== 'newest') return undefined;
    startPolling(async () => {
      const body = await api(listUrl(type, params, 1));
      if (current !== view) return;
      const fresh = body.data.entries.filter((entry) => !shown.has(entry.id));
      showTotal(body.data.total);
      refreshCounts();
      if (!fresh.length) return;
      const empty = tbody.querySelector('td.empty');
      if (empty) empty.parentElement.remove();
      tbody.prepend(
        ...fresh.map((entry) => {
          shown.add(entry.id);
          return row(entry, { ...ctx, fresh: true });
        }),
      );
      while (tbody.children.length > PAGE_SIZE * 4)
        tbody.lastElementChild.remove();
    });
    return undefined;
  }

  function emptyHint(type) {
    const hints = {
      request: 'Call your API and the requests show up here.',
      job: 'Wrap background work in telescope.recordJob() or @RecordJob(), and each run shows up here.',
      exception:
        'Good news: no unhandled errors. A 500 response records one here.',
      query:
        'Extend your Prisma client with telescopeQueries(), and every query shows up here.',
      log: 'Use TelescopeLogger as your app logger, and log lines show up here.',
      http: 'Calls your app makes with fetch, axios or http show up here.',
      mail: 'Call telescope.recordMail() where your app sends email.',
      sms: 'Call telescope.recordSms() where your app sends SMS.',
      notification:
        'Call telescope.recordNotification() where your app notifies someone.',
    };
    return hints[type.type] || null;
  }

  function exceptionViews(active) {
    return h(
      'div',
      { class: 'segmented', role: 'tablist' },
      h(
        'a',
        { href: '#/exceptions', class: active === 'grouped' ? 'active' : '' },
        'Grouped',
      ),
      h(
        'a',
        {
          href: '#/exceptions?view=all',
          class: active === 'all' ? 'active' : '',
        },
        'Every occurrence',
      ),
    );
  }

  /** One row per exception class and message. */
  function renderExceptionGroups(type) {
    const current = ++view;
    const total = h('span', { class: 'total' });
    const tbody = h('tbody', null, skeletonRows(4));
    shell(
      type.type,
      h(
        'section',
        { class: 'panel' },
        h(
          'div',
          { class: 'panel-head' },
          h('h2', null, icon(type.icon), type.label),
          total,
          h('span', { class: 'spacer' }),
          exceptionViews('grouped'),
        ),
        h(
          'table',
          null,
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', null, 'Exception'),
              h('th', { class: 'num' }, 'Times'),
              h('th', { class: 'num' }, 'First seen'),
              h('th', { class: 'num' }, 'Last seen'),
            ),
          ),
          tbody,
        ),
      ),
    );

    const load = async () => {
      const { data } = await api('/exceptions');
      if (current !== view) return;
      total.textContent = `${data.length.toLocaleString()} ${data.length === 1 ? 'kind' : 'kinds'}`;
      if (!data.length) {
        fill(
          tbody,
          emptyRow('No exceptions recorded.', emptyHint(type), 'alert'),
        );
        return;
      }
      fill(
        tbody,
        data.map((group) => {
          const [name, ...rest] = group.summary.split(': ');
          const open = () => (location.hash = `#/entries/${group.lastId}`);
          return h(
            'tr',
            {
              class: 'link',
              tabindex: '0',
              onclick: open,
              onkeydown: (event) => event.key === 'Enter' && open(),
            },
            h(
              'td',
              null,
              h('strong', null, name),
              h('div', { class: 'truncate muted' }, rest.join(': ')),
            ),
            h(
              'td',
              { class: 'num' },
              h(
                'span',
                { class: 'badge red' },
                `×${group.count.toLocaleString()}`,
              ),
            ),
            h('td', { class: 'num' }, when(group.firstSeen)),
            h('td', { class: 'num' }, when(group.lastSeen)),
          );
        }),
      );
    };
    load().catch((error) => {
      if (current === view && error.status !== 401)
        fill(
          tbody,
          emptyRow('Could not load the exceptions.', error.message, 'alert'),
        );
    });
    startPolling(async () => {
      await load();
      refreshCounts();
    });
  }

  // ---------- One entry ----------

  async function renderEntry(id) {
    const current = ++view;
    stopPolling();
    const content = h('div', null, h('p', { class: 'muted' }, 'Loading…'));
    shell(null, content);
    let body;
    try {
      body = await api(`/entries/${id}`);
    } catch (error) {
      if (current === view && error.status !== 401) {
        fill(
          content,
          h(
            'div',
            { class: 'panel' },
            h(
              'table',
              null,
              h(
                'tbody',
                null,
                emptyRow(
                  error.status === 404
                    ? 'This entry is gone.'
                    : 'Could not load the entry.',
                  error.status === 404
                    ? 'It was pruned or cleared.'
                    : error.message,
                  'search',
                ),
              ),
            ),
          ),
        );
      }
      return;
    }
    if (current !== view) return;
    const { entry, batch } = body.data;
    const type = BY_TYPE[entry.type] || TYPES[0];
    for (const link of root.querySelectorAll('.nav a'))
      link.classList.toggle('active', link.dataset.type === entry.type);
    const parent = batch.find(
      (item) => item.type === 'request' || item.type === 'job',
    );
    const isRequest = entry.type === 'request';

    fill(
      content,
      h(
        'div',
        { class: 'crumbs' },
        h('a', { href: `#/${type.path}` }, icon('back'), type.label),
        parent
          ? [
              h('span', null, '·'),
              h(
                'a',
                { href: `#/entries/${parent.id}` },
                `Part of ${parent.summary}`,
              ),
            ]
          : null,
      ),
      h(
        'div',
        { class: 'detail-head' },
        h(
          'h1',
          { class: 'title' },
          isRequest ? methodBadge(entry.content.method) : null,
          isRequest
            ? h('span', { class: 'mono' }, entry.content.uri)
            : entry.summary,
        ),
        h('div', { class: 'actions' }, detailActions(entry)),
      ),
      stats([
        [
          'Happened',
          `${new Date(entry.createdAt).toLocaleString()} · ${ago(entry.createdAt)}`,
        ],
        ...detailStats(entry, batch),
      ]),
      ...detailSections(entry),
      related(entry, batch),
    );
    if (entry.type === 'exception') showOccurrences(entry, content, current);
  }

  function detailActions(entry) {
    const c = entry.content || {};
    if (entry.type === 'request') {
      const key = actorKey(c.actor);
      return [
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            title: 'Hidden values are left as placeholders',
            onclick: () => copy(curlOf(c), 'cURL command copied'),
          },
          icon('terminal'),
          'Copy as cURL',
        ),
        key
          ? h(
              'a',
              {
                class: 'btn small',
                href: `#/requests?actor=${encodeURIComponent(key)}`,
              },
              icon('user'),
              'Their requests',
            )
          : null,
        h(
          'a',
          {
            class: 'btn small',
            href: `#/requests?search=${encodeURIComponent(c.uri.split('?')[0])}`,
          },
          icon('search'),
          'Same path',
        ),
      ];
    }
    if (entry.type === 'job')
      return h(
        'a',
        {
          class: 'btn small',
          href: `#/jobs?search=${encodeURIComponent(c.name)}`,
        },
        icon('clock'),
        'Other runs',
      );
    return null;
  }

  /** The request as a cURL command against this server. */
  function curlOf(c) {
    const quote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;
    const lines = [`curl -X ${c.method} ${quote(location.origin + c.uri)}`];
    const skip = [
      'host',
      'content-length',
      'connection',
      'accept-encoding',
      'cookie',
    ];
    for (const [name, value] of Object.entries(c.headers || {})) {
      if (skip.includes(name)) continue;
      const shown =
        value === HIDDEN
          ? name === 'authorization'
            ? 'Bearer <token>'
            : '<hidden>'
          : value;
      lines.push(
        `-H ${quote(`${name}: ${Array.isArray(shown) ? shown.join(', ') : shown}`)}`,
      );
    }
    if (c.files)
      lines.push('# multipart upload: add each file with -F field=@path');
    else if (
      c.payload &&
      typeof c.payload === 'object' &&
      Object.keys(c.payload).length
    )
      lines.push(`--data-raw ${quote(JSON.stringify(c.payload))}`);
    return lines.join(' \\\n  ');
  }

  const queriesStat = (c) =>
    typeof c.queryCount === 'number'
      ? h(
          'span',
          null,
          queriesOf(c.queryCount),
          h('span', { class: 'muted' }, ` · ${duration(c.queryMs)}`),
        )
      : null;

  function detailStats(entry, batch) {
    const c = entry.content || {};
    switch (entry.type) {
      case 'request':
        return [
          ['Status', statusBadge(c.status)],
          ['Duration', durationOf(c.durationMs)],
          ['Queries', queriesStat(c)],
          c.area ? ['Area', capital(c.area)] : null,
          c.client ? ['Client', clientText(c.client)] : null,
          ['Who', actorCell(c.actor)],
          ['IP address', c.ip ? h('span', { class: 'mono' }, c.ip) : null],
          ['Route', c.route ? h('span', { class: 'mono' }, c.route) : null],
          c.aborted
            ? ['Aborted', 'The client left before the response was sent.']
            : null,
        ];
      case 'job':
        return [
          ['Job', h('span', { class: 'mono' }, c.name)],
          ['Status', jobBadge(c.status)],
          ['Duration', durationOf(c.durationMs)],
          ['Queries', queriesStat(c)],
        ];
      case 'query': {
        const times =
          batch.filter(
            (item) =>
              item.type === 'query' &&
              fingerprintOf(item) === (c.fingerprint || entry.summary),
          ).length + 1;
        return [
          [
            'Operation',
            h(
              'span',
              { class: 'mono' },
              c.model ? `${c.model}.${c.operation}` : c.operation,
            ),
          ],
          [
            'Duration',
            h(
              'span',
              null,
              queryDuration(c.durationMs),
              c.slow ? h('span', { class: 'badge amber' }, ' Slow') : null,
            ),
          ],
          [
            'In its request',
            times > 1
              ? h(
                  'span',
                  { class: 'badge amber' },
                  icon('repeat'),
                  `Ran ${times} times`,
                )
              : 'Ran once',
          ],
          c.error
            ? ['Error', h('span', { class: 'badge red' }, c.error)]
            : null,
        ];
      }
      case 'exception':
        return [
          ['Class', h('strong', null, c.class)],
          ['Location', h('span', { class: 'mono' }, c.location)],
          ['Seen', h('span', { 'data-occurrences': '' }, '…')],
        ];
      case 'http':
        return [
          ['Status', callStatus(c.status, c.error)],
          ['Duration', durationOf(c.durationMs)],
          ['Host', h('span', { class: 'mono' }, c.host)],
          c.error
            ? ['Error', h('span', { class: 'badge red' }, c.error)]
            : null,
        ];
      case 'mail':
        return [
          ['To', c.to],
          ['From', c.from],
          ['Subject', c.subject],
          ['Sent by', c.sender],
          c.error
            ? ['Error', h('span', { class: 'badge red' }, c.error)]
            : null,
        ];
      case 'sms':
        return [
          ['To', h('span', { class: 'mono' }, c.to)],
          ['Sent by', c.sender],
          c.error
            ? ['Error', h('span', { class: 'badge red' }, c.error)]
            : null,
        ];
      case 'notification':
        return [
          ['To', c.to],
          ['Type', h('span', { class: 'mono' }, c.type)],
          ['Channel', c.channel],
        ];
      case 'log':
        return [
          ['Level', levelBadge(c.level)],
          ['Context', c.context],
        ];
      default:
        return [];
    }
  }

  /** How often the same exception was recorded, with a link to all of them. */
  async function showOccurrences(entry, content, current) {
    const slot = content.querySelector('[data-occurrences]');
    const search = entry.summary.slice(0, 191);
    try {
      const { data } = await api(
        `/entries?${new URLSearchParams({ type: 'exception', search, take: '1' })}`,
      );
      if (current !== view) return;
      fill(
        slot,
        h(
          'a',
          {
            href: `#/exceptions?${new URLSearchParams({ view: 'all', search })}`,
          },
          `${data.total.toLocaleString()} ${data.total === 1 ? 'time' : 'times'}`,
        ),
      );
    } catch {
      slot.textContent = '—';
    }
  }

  function tabbed(sections) {
    const present = sections.filter(
      ([, value]) => value !== undefined && value !== null,
    );
    if (!present.length) return null;
    const body = h('div');
    const buttons = present.map(([label, value, count], index) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: index === 0 ? 'active' : '',
          onclick: () => {
            buttons.forEach((b) => b.classList.remove('active'));
            buttons[index].classList.add('active');
            fill(body, value());
          },
        },
        label,
        count === undefined
          ? null
          : h('span', { class: `n${count.alarm ? ' alarm' : ''}` }, count.n),
      ),
    );
    body.append(present[0][1]());
    return h(
      'section',
      { class: 'panel' },
      h('div', { class: 'tabs', role: 'tablist' }, buttons),
      body,
    );
  }

  function detailSections(entry) {
    const c = entry.content || {};
    switch (entry.type) {
      case 'request':
        return [
          tabbed([
            ['Payload', () => codeBlock(c.payload)],
            ['Headers', () => codeBlock(c.headers)],
            ['Files', c.files ? () => codeBlock(c.files) : undefined],
          ]),
          tabbed([
            ['Response', () => codeBlock(c.response)],
            ['Response headers', () => codeBlock(c.responseHeaders)],
          ]),
        ];
      case 'job':
        return [
          c.error
            ? panel('Error', codeBlock(c.error, { json: false }))
            : panel('Result', codeBlock(c.result)),
        ];
      case 'query':
        return c.sql
          ? [
              panel('SQL', codeBlock(c.sql, { json: false })),
              panel('Bindings', codeBlock(c.bindings)),
            ]
          : [panel('Arguments', codeBlock(c.args))];
      case 'exception':
        return [panel('Stack trace', codeBlock(c.stack, { json: false }))];
      case 'mail':
        return [
          tabbed([
            [
              'Preview',
              c.html
                ? () =>
                    h('iframe', {
                      class: 'mail',
                      sandbox: '',
                      srcdoc: String(c.html),
                      title: 'Email preview',
                    })
                : undefined,
            ],
            [
              'Text',
              c.text ? () => codeBlock(c.text, { json: false }) : undefined,
            ],
            [
              'HTML source',
              c.html ? () => codeBlock(c.html, { json: false }) : undefined,
            ],
          ]),
        ];
      case 'http':
        return [
          tabbed([
            ['Request headers', () => codeBlock(c.headers)],
            [
              'Response headers',
              c.responseHeaders
                ? () => codeBlock(c.responseHeaders)
                : undefined,
            ],
          ]),
        ];
      case 'sms':
        return [panel('Message', codeBlock(c.text, { json: false }))];
      case 'notification':
        return [panel('Data', codeBlock(c.data))];
      case 'log':
        return [
          panel('Message', codeBlock(c.message, { json: false })),
          c.stack
            ? panel('Stack trace', codeBlock(c.stack, { json: false }))
            : null,
        ];
      default:
        return [panel('Content', codeBlock(c))];
    }
  }

  /** Everything else the same request or job run recorded, one tab per type. */
  function related(entry, batch) {
    const others = batch.filter(
      (item) => item.type !== 'request' && item.type !== 'job',
    );
    if (!others.length) return null;
    const groups = RELATED_ORDER.map((type) => [
      BY_TYPE[type],
      others.filter((item) => item.type === type),
    ]).filter(([, items]) => items.length);
    const where =
      entry.type === 'job' || batch.some((item) => item.type === 'job')
        ? 'job run'
        : 'request';
    return h(
      'div',
      null,
      h('h2', { class: 'section-title' }, `Recorded in the same ${where}`),
      tabbed(
        groups.map(([t, items]) => [
          t.label,
          () =>
            t.type === 'query'
              ? queryTable(items)
              : h(
                  'table',
                  null,
                  head(t.type),
                  h(
                    'tbody',
                    null,
                    items.map((item) => row(item)),
                  ),
                ),
          { n: items.length, alarm: t.type === 'exception' },
        ]),
      ),
    );
  }

  /** A request's queries, with the statements it ran more than once (N+1). */
  function queryTable(items) {
    const repeats = new Map();
    for (const item of items)
      repeats.set(
        fingerprintOf(item),
        (repeats.get(fingerprintOf(item)) || 0) + 1,
      );
    const repeated = [...repeats.values()].filter((n) => n > 1);
    const time = items.reduce(
      (sum, item) => sum + (item.durationMs ?? item.preview.durationMs ?? 0),
      0,
    );
    return h(
      'div',
      null,
      repeated.length
        ? h(
            'div',
            { class: 'notice', role: 'status' },
            icon('repeat'),
            h(
              'span',
              null,
              h(
                'strong',
                null,
                `Possible N+1: ${repeated.length} ${repeated.length === 1 ? 'statement' : 'statements'} ran more than once`,
              ),
              ` (${repeated.reduce((a, b) => a + b, 0)} of ${items.length} queries). Load them together, with include or one query using "in".`,
            ),
          )
        : null,
      h(
        'table',
        null,
        head('query'),
        h(
          'tbody',
          null,
          items.map((item) => row(item, { repeats })),
        ),
      ),
      h(
        'div',
        { class: 'pager' },
        `${items.length.toLocaleString()} ${items.length === 1 ? 'query' : 'queries'} · ${duration(time)} in the database`,
      ),
    );
  }

  // ---------- Polling and routing ----------

  function startPolling(tick) {
    stopPolling();
    if (!isLive()) return;
    pollTimer = setInterval(() => {
      if (document.hidden) return;
      tick().catch(() => undefined);
    }, POLL_MS);
  }

  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  function route() {
    stopPolling();
    const hash = location.hash.replace(/^#\/?/, '');
    const [path, query] = hash.split('?');
    const parts = path.split('/').filter(Boolean);
    if (parts[0] === 'entries' && /^\d+$/.test(parts[1] || ''))
      return renderEntry(Number(parts[1]));
    const type = BY_PATH[parts[0]];
    if (!type) {
      location.replace('#/requests');
      return undefined;
    }
    return renderList(type, new URLSearchParams(query || ''));
  }

  // "/" focuses the search box.
  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey)
      return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || ''))
      return;
    const search = root.querySelector('input[type=search]');
    if (!search) return;
    event.preventDefault();
    search.focus();
    search.select();
  });

  window.addEventListener('hashchange', route);
  applyTheme();
  takeHandedToken();
  loadSettings().finally(route);
})();
