let localDatabase;
const loginForm = document.querySelector('#unlock');
const loginStatus = document.querySelector('#notice');
const passwordField = document.querySelector('#secret');
const submitLogin = loginForm.querySelector('button');
const reveal = document.querySelector('#reveal');
reveal.addEventListener('change', () => {
  passwordField.type = reveal.checked ? 'text' : 'password';
});
loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (submitLogin.disabled) return;
  const entered = passwordField.value.trim();
  if (!entered) {
    loginStatus.textContent = 'Digite a senha para entrar.';
    passwordField.focus();
    return;
  }
  submitLogin.disabled = true;
  submitLogin.textContent = 'Abrindo…';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  loginStatus.textContent = 'Abrindo a base…';
  let failure = 'Não foi possível baixar a base. Confira sua conexão e tente novamente.';
  try {
    const response = await fetch('./bento.enc?v=' + loginForm.dataset.version, {cache:'no-store', signal:controller.signal});
    if (!response.ok) throw Error();
    const data = new Uint8Array(await response.arrayBuffer());
    clearTimeout(timeout);
    failure = 'Base incompleta ou desatualizada. Atualize a página e tente novamente.';
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== loginForm.dataset.version) throw Error();
    failure = 'Não foi possível verificar a senha. Tente no Chrome ou Safari atualizado.';
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(entered), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({name:'PBKDF2', salt:data.slice(0,16), iterations:600000, hash:'SHA-256'}, material, {name:'AES-GCM', length:256}, false, ['decrypt']);
    failure = 'Senha incorreta. Confira maiúsculas e símbolos em Mostrar senha.';
    const bytes = await crypto.subtle.decrypt({name:'AES-GCM', iv:data.slice(16,28)}, key, data.slice(28));
    failure = 'Erro ao abrir os indicadores. Recarregue a página.';
    const SQL = await initSqlJs();
    localDatabase = new SQL.Database(new Uint8Array(bytes));
    localDatabase.run('PRAGMA query_only=ON');
    localDatabase.run('PRAGMA trusted_schema=OFF');
    await load();
    loginForm.hidden = true;
    document.querySelector('main').hidden = false;
    document.querySelector('#exit').hidden = false;
  } catch {
    loginStatus.textContent = failure;
    passwordField.focus();
  } finally {
    clearTimeout(timeout);
    reveal.checked = false;
    passwordField.type = 'password';
    passwordField.value = '';
    submitLogin.textContent = 'Entrar';
    submitLogin.disabled = false;
  }
});
document.querySelector('#exit').onclick = () => location.reload();
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

window.addEventListener('DOMContentLoaded', () => {
  if (!window.crypto?.subtle || !window.WebAssembly || typeof initSqlJs !== 'function' || typeof load !== 'function' || typeof queries === 'undefined') {
    loginStatus.textContent = 'Painel indisponível. Abra o link HTTPS no Chrome ou Safari atualizado e recarregue a página.';
    return;
  }
  submitLogin.disabled = false;
  submitLogin.textContent = 'Entrar';
  loginStatus.textContent = 'Digite a senha para acessar o painel.';
});

function localAnalysis(options) {
  if (!localDatabase) throw new Error('Selecione o arquivo bento.sqlite3 para começar. Os dados são lidos neste dispositivo.');
  const segment = options.get('segment') || '';
  const kind = options.get('kind') || '';
  const selected = options.get('person');
  const role = options.get('view');
  const field = role === 'clients' ? 'client' : 'professional';
  function rows(name, args) {
    const statement = localDatabase.prepare(queries[name].replaceAll('{field}', field));
    try {
      statement.bind(args);
      const result = [];
      while (statement.step()) result.push(statement.getAsObject());
      return result;
    } finally {
      statement.free();
    }
  }
  const scalar = (name, args) => Object.values(rows(name, args)[0])[0];
  const [first, reference] = localDatabase.exec('SELECT min(day),max(day) FROM sale')[0].values[0];
  const iso = value => new Date(value).toISOString().slice(0,10);
  const period = options.get('period');
  let start = first;
  let end = reference;
  let previousBounds = null;
  if (period === 'custom') {
    start = options.get('start');
    end = options.get('end');
    if (!(first <= start && start <= end && end <= reference)) throw new Error('Confira as datas do período.');
    const yesterday = Date.parse(start) - 86400000;
    previousBounds = [iso(yesterday - (Date.parse(end) - Date.parse(start))), iso(yesterday)];
  } else if (period !== 'all') {
    const size = { month: 1, quarter: 3, semester: 6, year: 12 }[period];
    const [year, month, day] = end.split('-').map(Number);
    const begin = Math.floor((month - 1) / size) * size;
    start = iso(Date.UTC(year, begin, 1));
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const priorLast = new Date(Date.UTC(year, month - size, 0)).getUTCDate();
    const priorDay = day === last ? priorLast : Math.min(day, priorLast);
    previousBounds = [iso(Date.UTC(year, begin - size, 1)), iso(Date.UTC(year, month - size - 1, priorDay))];
  }
  const agenda = role === 'agenda' && localDatabase.exec("SELECT 1 FROM sqlite_master WHERE name='reservation_day'").length
    ? rows('agenda', []) : [];
  function report(from, to) {
    const dates = [from, to];
    const filters = [...dates, segment, segment, kind, kind];
    const methods = rows('methods', dates);
    methods.forEach(row => { row.no_cash = nonCash.includes(row.method); });
    const result = {
      start: from, cutoff: to, agenda, commercial: rows('commercial', filters), daily: rows('daily', filters), mix: rows('mix', filters),
      ledger: rows('ledger', dates), methods, credit: scalar('credit', dates),
      future: scalar('future', [reference]), gifts: scalar('gifts', dates),
      retention: rows('retention', [...dates, ...dates, to])[0],
    };
    if (role === 'clients' || role === 'professionals') {
      result.listing = rows('listing', filters);
      const profile = result.listing.find(row => row.name === selected);
      if (profile) {
        profile.portfolio = rows('profile_portfolio', [...dates, selected]);
        profile.items = rows('profile_items', [...filters, selected]);
        if (role === 'professionals') {
          profile.retention = rows('profile_retention', [selected, from, to, segment, segment, to, selected, selected, segment, segment])[0];
        }
      }
      result.profile = profile;
    }
    return result;
  }
  const current = report(start, end);
  const previous = previousBounds && previousBounds[1] >= first ? report(...previousBounds) : null;
  return { first, reference, current, previous, previous_bounds: previousBounds,
    listing: current.listing, profile: current.profile, previous_profile: previous?.profile };
}
