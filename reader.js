let localDatabase;
const input = document.querySelector('#database');
input.addEventListener('change', async () => {
  const file = input.files[0];
  if (!file) return;
  try {
    const SQL = await initSqlJs();
    const candidate = new SQL.Database(new Uint8Array(await file.arrayBuffer()));
    candidate.run('PRAGMA query_only=ON');
    candidate.run('PRAGMA trusted_schema=OFF');
    candidate.exec('SELECT sale.item, payment.method, ledger.category, gift.discount FROM sale,payment,ledger,gift LIMIT 0');
    localDatabase?.close();
    localDatabase = candidate;
    person = '';
    search = '';
    controls.period.value = 'month';
    custom.hidden = true;
    startInput.value = endInput.value = '';
    await load();
  } catch {
    alert('Não foi possível abrir a base. Escolha o arquivo bento.sqlite3 gerado pelo Bento.');
  }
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
  function report(from, to) {
    const dates = [from, to];
    const filters = [...dates, segment, segment, kind, kind];
    const methods = rows('methods', dates);
    methods.forEach(row => { row.no_cash = nonCash.includes(row.method); });
    const result = {
      start: from, cutoff: to, commercial: rows('commercial', filters), mix: rows('mix', filters),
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
