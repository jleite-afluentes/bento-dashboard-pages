const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const integer = new Intl.NumberFormat('pt-BR');
const percentage = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'always' });
const mediumDate = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const printButton = document.querySelector('#print');
printButton.addEventListener('click', () => window.print());
window.addEventListener('beforeprint', () => {
  const context = [document.querySelector('nav [aria-pressed=true]').textContent];
  if (view !== 'finance') context.push(controls.segment.value || 'Todos os segmentos', controls.kind.value || 'Todos os tipos');
  if (profileView() && !person && search) context.push('Busca por ' + search);
  document.querySelector('#print-context').textContent = context.join(' · ');
  document.body.classList.toggle('print-profile', profileView() && Boolean(person));
});
const dashboard = document.querySelector('#dashboard');
const controls = Object.fromEntries(['period', 'segment', 'kind', 'compare'].map(id => [id, document.querySelector('#' + id)]));
const buttons = document.querySelectorAll('[data-view]');
let view = 'commercial';
let data;
let request;
let peopleRequest;
let person = '';
let search = '';

const money = cents => currency.format(cents / 100);
const ratio = (numerator, denominator) => denominator ? percentage.format(numerator / denominator) : '—';
const total = (rows, field) => rows.reduce((sum, row) => sum + row[field], 0);
const month = value => value.split('-').reverse().join('/');
const date = value => mediumDate.format(new Date(value + 'T12:00:00Z'));
const range = (start, end) => `${date(start)} a ${date(end)}`;
const escaped = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const key = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('pt-BR');
const previous = () => controls.compare.checked ? data.previous : null;
const profileView = () => view === 'clients' || view === 'professionals';

function table(title, headings, rows) {
  return `<section class="panel">
    <h2>${escaped(title)}</h2>
    <div class="table-scroll"><table aria-label="${escaped(title)}">
      <thead><tr>${headings.map(heading => `<th scope="col">${escaped(heading)}</th>`).join('')}</tr></thead>
      <tbody>${rows.length ? rows.map(([label, ...values]) => `<tr><th scope="row">${escaped(label)}</th>
        ${values.map(value => `<td>${escaped(value)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${headings.length}">Nenhum registro neste período.</td></tr>`}</tbody>
    </table></div>
  </section>`;
}

function delta(value, base) {
  if (base == null) return '';
  if (base === 0) return value === 0 ? '<span class="delta">Sem variação</span>' : '<span class="delta">Base anterior zerada</span>';
  const rate = (value - base) / Math.abs(base);
  return `<span class="delta ${rate < 0 ? 'down' : ''}">${signed.format(rate)} vs. anterior</span>`;
}

function cards(metrics) {
  return `<section class="metrics" aria-label="Indicadores">
    ${metrics.map(([label, value, detail, change = '']) => `<article class="card"><p>${label}</p>
      <strong class="value">${value}</strong><p class="detail">${detail}</p>${change}</article>`).join('')}
  </section>`;
}

function chart(title, rows, { compare = false, maximum, format = money } = {}) {
  const scale = maximum || Math.max(1, ...rows.flatMap(row => [Math.abs(row.amount), Math.abs(row.base ?? 0)]));
  const bar = (amount, secondary = false) => `<div class="bar-line">
    <span class="track" aria-hidden="true"><span class="bar ${secondary ? 'secondary' : ''} ${amount < 0 ? 'negative' : ''}" style="width:${100 * Math.abs(amount) / scale}%"></span></span>
    <span class="amount">${format(amount)}</span></div>`;
  return `<section class="panel chart-panel"><h2>${title}</h2>
    ${compare ? '<p class="legend"><span>Atual</span><span>Anterior</span></p>' : ''}
    <div class="chart">${rows.length ? rows.map(row => `<div class="bar-row">
      <div class="bar-label">${escaped(row.label)}${row.baseLabel ? `<small>${escaped(row.baseLabel)}</small>` : ''}</div>
      <div>${bar(row.amount)}${row.base != null ? bar(row.base, true) : ''}</div></div>`).join('') : '<p>Nenhum registro neste período.</p>'}</div>
  </section>`;
}

function monthlyRows(current, prior, field) {
  const index = (rows, start) => {
    const [year, monthNumber] = start.split('-').map(Number);
    return new Map(rows.map(row => {
      const [rowYear, rowMonth] = row.month.split('-').map(Number);
      return [(rowYear - year) * 12 + rowMonth - monthNumber, row];
    }));
  };
  const values = index(current, data.current.start);
  const historical = previous() ? index(prior, previous().start) : new Map();
  return [...new Set([...values.keys(), ...historical.keys()])].sort((a, b) => a - b).map(offset => {
    const row = values.get(offset);
    const base = historical.get(offset);
    const [year, m] = data.current.start.split('-').map(Number);
    const missing = new Date(Date.UTC(year, m - 1 + offset, 1)).toISOString().slice(0, 7);
    return { label: month(row?.month ?? missing), amount: row?.[field] ?? 0,
      base: previous() ? base?.[field] ?? 0 : null, baseLabel: base?.month ? month(base.month) : '' };
  });
}

let selectedWeek = '';
const weekdays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const offsetDay = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const weekdayIndex = day => (new Date(day).getUTCDay() + 6) % 7;

function reservationPanel(days) {
  const history = data.current.agenda || [];
  if (!history.length) return '<p class="note">Base sem histórico de reservas.</p>';
  const last = history.filter(r=>!r.partial).at(-1).day;
  const records = new Map(history.map(r => [r.day, r]));
  const rows = days.filter(d => d.covered).map(d => records.get(d.day)).filter(Boolean);
  const count = field => total(rows, field);
  const bookings = count('bookings');
  const heading = `<section class="week-picker"><div><h2>Agendamentos · salão inteiro</h2>
    <p>Histórico de ${range(history[0].day, last)}. ${history.some(r=>r.partial)?'Setembro após 04/09 contém apenas reservas de uma exportação parcial. ':''}Os filtros de segmento e item se aplicam às vendas.</p></div>
    <button type="button" id="recent-bookings" class="delta">Ver última semana completa do histórico</button></section>`;
  if (!bookings) return heading + '<p class="note">Sem registros de agenda neste recorte. As comandas continuam disponíveis abaixo.</p>';
  return heading + cards([
    ['Reservas',integer.format(bookings),'Registros por serviço, incluindo cancelamentos'],
    ['Pagas ou finalizadas', integer.format(count('paid')+count('finished')), 'Conforme o status na agenda'],
    ['Cancelamentos',integer.format(count('cancelled')),ratio(count('cancelled'),bookings)+' das reservas'],
    ['Faltas',integer.format(count('absent')),ratio(count('absent'),bookings)+' das reservas']
  ]) + table('Reservas por data de atendimento', ['Dia','Reservas','Clientes agendados','Clientes em todos os status','Pagas','Finalizadas','Canceladas','Faltas','Outros status'],
    days.map(({day,label,covered}) => {
      const r = records.get(day);
      if (!covered || !r) return [label,!covered || day < history[0].day || day > last ? 'Fora da cobertura' : 'Sem registro', ...Array(7).fill('—')];
      return [label+(r.partial?' *':''),r.bookings,r.scheduled ?? '—',r.clients,r.paid,r.finished,r.cancelled,r.absent,r.bookings-r.paid-r.finished-r.cancelled-r.absent];
    })) + '<p class="note">Agendados conta cada nome uma vez por data com status Agendado na exportação. * Exportação parcial. Uma pessoa pode reservar vários serviços. Outros status incluem agendado, aguardando e em atendimento. A última data pode estar incompleta.</p>';
}

dashboard.addEventListener('click', event => {
  if (!event.target.closest('#recent-bookings')) return;
  const last = data.current.agenda.filter(r=>!r.partial).at(-1).day;
  const monday = offsetDay(last, -weekdayIndex(last) - 7);
  monthlyAgenda = false;
  selectedWeek = monday;
  controls.period.value = 'custom';
  custom.hidden = false;
  startInput.value = monday;
  endInput.value = offsetDay(monday, 6);
  endInput.setCustomValidity('');
  custom.requestSubmit();
});

const positions = {Cabelo:8, Unha:5, Spa:3, Maquiagem:2};

function opening(day) {
  const modern = day >= '2026-12-01';
  const i = weekdayIndex(day);
  if (!modern && i === 6) return {hours:0, label:'Fechado'};
  const start = modern ? 9 : 8;
  const end = i === 4 || i === 5 ? 19 : 18;
  return {hours:end-start, label:`0${start}:00 às ${end}:00`};
}

function capacityPanel(days) {
  const filter = controls.segment.value;
  const segments = Object.entries(positions).filter(([name]) => !filter || filter === name);
  if (!segments.length || controls.kind.value === 'Produto')
    return '<p class="note">Capacidade disponível para serviços de Cabelo, Unha, Spa e Maquiagem. Selecione Todos ou Serviço.</p>';
  const seats = segments.reduce((n,[,v]) => n+v,0);
  const values = hours => [...segments.map(([,n]) => integer.format(n*hours)), integer.format(seats*hours)];
  let hours = 0;
  const rows = days.filter(d => d.covered).map(d => {
    const schedule = opening(d.day);
    hours += schedule.hours;
    return [d.label, schedule.label, ...values(schedule.hours)];
  });
  rows.push(['Total',hours+' h',...values(hours)]);
  return table('Capacidade física · horas de atendimento disponíveis',
    ['Dia','Expediente',...segments.map(([name,n]) => name+' ('+n+')'),'Total'],rows) +
    `<p class="note">${seats} posições × ${hours} horas de funcionamento = <strong>${integer.format(seats*hours)} horas de atendimento possíveis</strong> no recorte. Cada posição conta uma hora por hora aberta. Capacidade teórica, sem descontar pausas, bloqueios, feriados ou indisponibilidade da equipe.</p>`;
}

let monthlyAgenda = false, selectedMonth = '', heatMetric = 'sales';
const heatFields = {sales:'Faturamento', commands:'Comandas', services:'Itens de serviço', scheduled:'Clientes agendados', bookings:'Reservas', clients:'Clientes na agenda', cancelled:'Cancelamentos', absent:'Faltas'};
function heatMap(days) {
  const agenda = new Map((data.current.agenda || []).map(r => [r.day,r]));
  const reservations = ['scheduled','bookings','clients','cancelled','absent'].includes(heatMetric);
  const points = days.map(({day,row,covered}) => {
    const value = covered ? (reservations ? agenda.get(day) : row)?.[heatMetric] : undefined;
    return {day, value, covered};
  });
  const valid = points.filter(p => p.value != null);
  const top = valid.sort((a,b) => b.value-a.value)[0];
  const format = n => heatMetric === 'sales' ? money(n) : integer.format(n);
  const tone = v => v == null ? 'missing' : v < 0 ? 'negative' : v === 0 ? 'zero' : 'level'+Math.ceil(5*v/top.value);
  const cells = points.map(({day,value,covered}) => {
    const shown = value == null ? '—' : format(value);
    return `<button type="button" data-day="${day}" class="${tone(value)}" ${covered?'':'disabled'} aria-label="${date(day)}, ${heatFields[heatMetric]}, ${covered ? value==null?'sem registro':shown:'fora do período'}">
      <span>${day.slice(8)}${monthlyAgenda?'':'/'+day.slice(5,7)}</span><strong>${shown}</strong><small>${value==null?'—':heatMetric==='sales'?new Intl.NumberFormat('pt-BR',{notation:'compact',maximumFractionDigits:1}).format(value/100):shown}</small></button>`;
  }).join('');
  return `<section class="panel heat"><div class="week-picker"><div><h2>Mapa de calor</h2>
    <p>${reservations?'Agenda do salão inteiro · todos os segmentos':'Vendas com os filtros selecionados'} · ${valid.length} dias com registros</p></div>
    <label>Indicador<select id="heat-field">${Object.entries(heatFields).map(([k,v])=>`<option value="${k}" ${k===heatMetric?'selected':''}>${v}</option>`).join('')}</select></label></div>
    <div class="heat-scroll"><div class="heat-grid">${weekdays.map(n=>`<b>${n}</b>`).join('')}${'<i></i>'.repeat(weekdayIndex(points[0].day))}${cells}</div></div>
    <div class="heat-key">Menor ${[1,2,3,4,5].map(n=>`<i class="level${n}"></i>`).join('')} Maior · — sem registro · 0 registrado</div>
    <p id="day-summary" aria-live="polite">${top ? `Pico de ${heatFields[heatMetric].toLowerCase()} em ${date(top.day)} · <strong>${format(top.value)}</strong>. Selecione um dia para ver os detalhes.` : 'Sem registros neste recorte. Escolha outro período ou indicador.'}</p>
    <p class="detail">Cores relativas ao maior valor exibido. Toque para consultar o valor exato. O movimento diário não mede a ocupação em horas.</p></section>`;
}

dashboard.addEventListener('click', event => {
  const mode = event.target.closest('[data-scale]');
  if (mode) {
    monthlyAgenda = mode.dataset.scale === 'month';
    render();
    document.querySelector('[data-scale][aria-pressed=true]').focus({preventScroll:true});
    return;
  }
  const cell = event.target.closest('[data-day]');
  if (!cell) return;
  const d = cell.dataset.day;
  const sale = data.current.daily.find(r=>r.day===d);
  const booking = data.current.agenda?.find(r=>r.day===d);
  dashboard.querySelectorAll('[data-day]').forEach(el=>el.setAttribute('aria-pressed',String(el===cell)));
  document.querySelector('#day-summary').textContent = [
    date(d),opening(d).label,
    sale ? money(sale.sales)+' em '+sale.commands+' comandas · '+sale.services+' itens de serviço' : 'Sem vendas registradas no filtro',
    booking ? booking.bookings+' reservas no salão · '+(booking.scheduled ?? '—')+' clientes agendados · '+booking.clients+' clientes em todos os status · '+booking.cancelled+' cancelamentos · '+booking.absent+' faltas' : 'Sem dados da agenda'
  ].join(' · ');
});

function upcomingPanel() {
  const history = data.current.agenda || [];
  const today = new Intl.DateTimeFormat('sv-SE').format(new Date());
  const future = history.filter(r=>r.day>=today && r.scheduled != null);
  const title = 'Clientes agendados · hoje e próximos dias';
  if (!future.length) return `<section class="panel"><h2>${title}</h2>
    <p>Sem agenda atualizada para hoje ou datas futuras. A quantidade de clientes é desconhecida.</p></section>`;
  return table(title, ['Data','Clientes agendados','Serviços agendados'],
    future.map(r=>[date(r.day),r.scheduled,r.scheduled_services])) +
    '<p class="note">Salão inteiro, independente do período de vendas. Cada nome com status Agendado conta uma vez por dia na última exportação disponível.</p>';
}

function agendaView() {
  const {start, cutoff, daily} = data.current;
  const first = start < data.first ? data.first : start;
  const byDate = new Map(daily.map(row => [row.day, row]));
  const weeks = [];
  for (let d = offsetDay(cutoff, -weekdayIndex(cutoff)); offsetDay(d, 6) >= first; d = offsetDay(d, -7)) weeks.push(d);
  if (!weeks.includes(selectedWeek)) selectedWeek = weeks[0];
  const months = [];
  for (let d=cutoff.slice(0,7)+'-01'; d.slice(0,7)>=first.slice(0,7); d=offsetDay(d,-1).slice(0,7)+'-01') months.push(d.slice(0,7));
  if (!months.includes(selectedMonth)) selectedMonth = months[0];
  const begin = monthlyAgenda ? selectedMonth+'-01' : selectedWeek;
  const countDays = monthlyAgenda ? new Date(Date.UTC(+begin.slice(0,4), +begin.slice(5,7), 0)).getUTCDate() : 7;
  const days = Array.from({length:countDays}, (_,i) => {
    const day = offsetDay(begin,i);
    const label = weekdays[weekdayIndex(day)] + ' ' + day.slice(5).split('-').reverse().join('/');
    return {day, label, row: byDate.get(day), covered: day >= first && day <= cutoff};
  });
  const entries = days.filter(d => d.row).map(d => d.row);
  const volume = controls.kind.value === 'Produto' ? 'commands' : 'service_orders';
  const volumeLabel = volume === 'commands' ? 'Comandas com produto' : 'Comandas com serviço';
  const peak = [...entries].sort((a,b) => b[volume] - a[volume])[0];
  const chartDays = days.filter(d => d.covered);
  const plot = field => chartDays.map(d => ({label:d.label, amount:d.row?.[field] ?? 0}));
  const mean = (report, field, i) => {
    const rows = report?.daily.filter(r => weekdayIndex(r.day) === i);
    return rows?.length ? total(rows, field) / rows.length : null;
  };
  const averages = weekdays.map((name, i) => {
    const rows = daily.filter(r => weekdayIndex(r.day) === i);
    const avg = mean(data.current, 'sales', i);
    const base = mean(previous(), 'sales', i);
    return [name, rows.length, rows.length ? mean(data.current, volume, i).toLocaleString('pt-BR', {maximumFractionDigits:1}) : '—',
      avg == null ? '—' : money(avg), ...(previous() ? [base == null ? '—' : money(base)] : [])];
  });
  const options = monthlyAgenda ? months.map(m=>`<option value="${m}" ${m===selectedMonth?'selected':''}>${month(m)}</option>`) :
    weeks.map(w=>`<option value="${w}" ${w===selectedWeek?'selected':''}>${range(w,offsetDay(w,6))}</option>`);
  return `<section class="week-picker"><div><button data-scale="week" aria-pressed="${!monthlyAgenda}">Semanal</button>
    <button data-scale="month" aria-pressed="${monthlyAgenda}">Mensal</button>
    <p>${range(chartDays[0].day,chartDays.at(-1).day)}${chartDays.length<countDays?' · período parcial':''}</p></div>
    <label>${monthlyAgenda?'Mês':'Semana'} de referência<select id="week">${options.join('')}</select></label></section>` +
    upcomingPanel() + heatMap(days) + cards([
      [monthlyAgenda?'Faturamento do mês':'Faturamento da semana',money(total(entries,'sales')),'Vendas pela data da comanda'],
      [volumeLabel, integer.format(total(entries,volume)),peak?.[volume] ? 'Pico em ' + date(peak.day) + ' · ' + peak[volume] : 'Sem movimento registrado'],
      ['Comandas totais',integer.format(total(entries,'commands')),'Dentro dos filtros selecionados'],
      ['Ocupação da agenda','Indisponível','Faltam horários completos e duração dos atendimentos.']
    ]) + capacityPanel(days) + reservationPanel(days) + `<h2>Vendas pela data da comanda</h2><div class="panels">
    ${chart(volumeLabel + ' por dia',plot(volume),{format:v=>integer.format(v)})}
    ${chart('Faturamento por dia',plot('sales'))}</div>
    ${table(monthlyAgenda?'Detalhamento do mês':'Detalhamento da semana',['Dia','Faturamento','Comandas','Comandas com serviço','Itens de serviço','% do faturamento'],
      days.map(({label,row,covered}) => !covered ? [label,'Fora do recorte','—','—','—','—'] :
      [label,row ? money(row.sales) : 'Sem registro',row?.commands ?? 0,row?.service_orders ?? 0,row?.services ?? 0,ratio(row?.sales ?? 0,total(entries,'sales'))]))}
    <p class="note">Uma comanda pode incluir vários serviços. O volume indica vendas registradas, sem medir horas ocupadas ou reservas. Dias sem registros podem incluir folgas. O último dia da base pode estar incompleto.</p>
    ${table('Médias por dia da semana · período completo do filtro',['Dia','Dias com vendas',volumeLabel + ' / dia','Faturamento / dia',...(previous()?['Média no período anterior']:[])],averages)}
    <p class="note">Médias calculadas apenas sobre datas com vendas no recorte. O faturamento inclui itens sem entrada financeira.</p>`;
}
dashboard.addEventListener('change', event => {
  if (event.target.id === 'heat-field') {
    heatMetric = event.target.value;
    render();
    document.querySelector('#heat-field').focus({preventScroll:true});
    return;
  }
  if (event.target.id !== 'week') return;
  if (monthlyAgenda) selectedMonth = event.target.value;
  else selectedWeek = event.target.value;
  render();
  document.querySelector('#week').focus({preventScroll:true});
});

function commercialView() {
  const { current } = data;
  const prior = previous();
  const revenue = total(current.commercial, 'sales');
  const orders = total(current.commercial, 'commands');
  const priorOrders = prior && total(prior.commercial, 'commands');
  const eligible = total(current.commercial, 'eligible');
  const priorEligible = prior && total(prior.commercial, 'eligible');
  const ticket = eligible ? total(current.commercial, 'ticket_base') / eligible : null;
  const priorTicket = priorEligible ? total(prior.commercial, 'ticket_base') / priorEligible : null;
  const mix = new Map();
  for (const { segment, kind, amount } of current.mix) {
    const amounts = mix.get(segment) ?? { Produto: 0, Serviço: 0 };
    amounts[kind] = (amounts[kind] ?? 0) + amount;
    mix.set(segment, amounts);
  }
  const retention = current.retention;
  return cards([
    ['Vendas de itens', money(revenue), 'Pela data da comanda', delta(revenue, prior && total(prior.commercial, 'sales'))],
    ['Comandas com itens', integer.format(orders), 'Data, número e cliente', delta(orders, priorOrders)],
    ['Ticket médio', ticket != null ? money(ticket) : '—', 'Por comanda elegível', ticket != null ? delta(ticket, priorTicket) : ''],
    ['Retorno em 90 dias', ratio(retention.returned, retention.eligible), `${integer.format(retention.eligible)} clientes na coorte geral`],
  ]) + `<div class="panels">
    <div>${overview()}</div>
    ${chart('Evolução das vendas', monthlyRows(current.commercial, prior?.commercial ?? [], 'sales'), { compare: !!prior })}
    ${table('Vendas por segmento', ['Segmento', 'Serviços', 'Produtos', 'Participação'],
      [...mix].map(([segment, amounts]) => [segment, money(amounts.Serviço), money(amounts.Produto),
        ratio(amounts.Serviço + amounts.Produto, revenue)]))}
  </div>
  <p class="note">Vale-Presente adquirido no período: <strong>${money(current.gifts)}</strong>.
  Retorno geral e Vale-Presente usam a base completa do período.${mix.has('Sem classificação') ? ' Há itens sem segmento neste recorte.' : ''}</p>`;
}

function financeView() {
  const { current } = data;
  const prior = previous();
  const values = [
    ['Com conta informada', 'with_account', 'Registrado no AVEC, sujeito a conciliação'],
    ['Sem conta informada', 'pending', 'Receitas com confirmação pendente'],
    ['Sem entrada financeira', 'no_cash', 'Cortesia, Voucher, Vale-Presente e Permuta'],
  ];
  const recorded = ['with_account', 'pending', 'no_cash', 'other'].reduce((sum, field) => sum + total(current.ledger, field), 0);
  const allocation = [...values, ['Outras classificações', 'other']]
    .map(([label, field]) => [label, total(current.ledger, field)]).filter(([, amount]) => amount);
  return cards([
    ...values.map(([label, field, detail]) => {
      const value = total(current.ledger, field);
      return [label, money(value), detail, delta(value, prior && total(prior.ledger, field))];
    }),
    ['Crédito Cliente', money(current.credit), 'Débitos lançados antes das quitações', delta(current.credit, prior?.credit)],
  ]) + `<div class="panels">
    ${chart('Evolução dos valores com conta informada', monthlyRows(current.ledger, prior?.ledger ?? [], 'with_account'), { compare: !!prior })}
    ${table('Composição dos lançamentos positivos', ['Classificação', 'Valor', 'Participação'],
      allocation.map(([label, amount]) => [label, money(amount), ratio(amount, recorded)]))}
    ${table('Pagamento por meio', ['Meio', 'Valor', 'Natureza'],
      current.methods.map(row => [row.method, money(row.amount), row.no_cash ? 'Sem entrada' : 'A conciliar']))}
  </div>
  <p class="note">Após a data de corte: <strong>${money(current.future)}</strong> com datas futuras.
  Conta informada no AVEC não comprova liquidação bancária.</p>`;
}

function profileDetail(profile, historical) {
  if (!profile) return '<p class="note">O perfil selecionado não tem itens no período ou no filtro atual.</p>';
  const clients = view === 'clients';
  const retention = profile.retention;
  return `<h2 class="profile-name">${escaped(profile.name)}</h2>` + cards([
    [clients ? 'Consumo no período' : 'Vendas atribuídas', money(profile.amount), 'Serviços e produtos', delta(profile.amount, historical?.amount)],
    ['Comandas', integer.format(profile.commands), 'No período selecionado', delta(profile.commands, historical?.commands)],
    clients ? ['Última comanda', date(profile.last_visit), 'Dentro do período']
      : ['Clientes', integer.format(profile.clients), 'Com itens atribuídos', delta(profile.clients, historical?.clients)],
    clients ? ['Segmentos consumidos', integer.format(profile.portfolio.filter(row => row.label !== 'Sem classificação').length), 'Perfil completo no período']
      : ['Retorno ao profissional em 90 dias', ratio(retention.same, retention.eligible), `${integer.format(retention.eligible)} clientes elegíveis em serviços`],
  ]) + `<div class="panels">
    <div class="full">${portfolio(profile)}</div>
    ${table(clients ? 'Itens consumidos' : 'Itens atribuídos', ['Item', 'Tipo', 'Linhas', 'Valor'],
      profile.items.map(row => [row.label, row.kind, integer.format(row.uses), money(row.amount)]))}
    ${retention ? table('Desfecho de retorno em 90 dias', ['Desfecho', 'Clientes', 'Participação'], [
      ['Mesmo profissional', retention.same], ['Outro profissional', retention.others],
      ['Atendimento sem profissional identificado', retention.unidentified],
      ['Sem novo atendimento observado', retention.eligible - retention.same - retention.others - retention.unidentified],
    ].map(([label, value]) => [label, integer.format(value), ratio(value, retention.eligible)])) : ''}
  </div>`;
}

const palette = { Cabelo: '#19614c', Unha: '#bf6c54', Spa: '#86619d', Copa: '#ba8625', Massagem: '#438398', Maquiagem: '#b34670' };

function composition(rows, title) {
  const sum = total(rows, 'amount');
  const positive = rows.filter(row => row.amount > 0);
  const scale = total(positive, 'amount');
  let position = 0;
  const slices = positive.map(row => {
    const start = position;
    position += row.amount / scale * 100;
    return (palette[row.label] || '#849188') + ' ' + start + '% ' + position + '%';
  });
  const legend = rows.map(row => `<button class="slice" data-segment="${escaped(row.label)}">
    <i style="background:${palette[row.label] || '#849188'}"></i>
    <span>${escaped(row.label)}</span><strong>${ratio(row.amount, sum)}</strong><span>${money(row.amount)}</span>
  </button>`).join('');
  return `<section class="panel composition"><h2>${title}</h2>
    <div class="distribution"><div class="ring" style="background:${slices.length ? 'conic-gradient(' + slices.join(',') + ')' : '#eef1ea'}">
      <strong>${money(sum)}</strong></div><div class="slices">${legend || 'Sem vendas no recorte.'}</div></div>
    <p class="detail">Selecione um segmento para filtrar os resultados.</p></section>`;
}

function overview() {
  const bySegment = new Map();
  for (const row of data.current.mix) {
    bySegment.set(row.segment, (bySegment.get(row.segment) || 0) + row.amount);
  }
  const rows = [...bySegment].map(([label, amount]) => ({ label, amount })).sort((a,b) => b.amount - a.amount);
  return composition(rows, 'Participação nas vendas') + (profileView() ? '' : `
    <div class="actions"><button data-view="clients">Ver clientes ↗</button>
      <button data-view="professionals">Ver profissionais ↗</button></div>`);
}

function portfolio(profile) {
  const rows = profile.portfolio;
  return composition(rows, 'Perfil completo no período · todos os segmentos e tipos') +
    table('Composição do perfil', ['Segmento', 'Serviços', 'Produtos', 'Itens distintos'],
      rows.map(row => [row.label, money(row.services), money(row.products), row.variety]));
}

function listProfiles() {
  const list = document.querySelector('#people-list');
  const sales = total(data.current.commercial, 'sales');
  const matches = data.listing.filter(item => key(item.name).includes(key(search)));
  list.innerHTML = matches.map(item => `<button class="person" data-person="${escaped(item.name)}" aria-pressed="${item.name === person}">
    <span>${escaped(item.name)}</span><strong>${ratio(item.amount, sales)}</strong>
    <small>${money(item.amount)} · ${integer.format(item.commands)} comandas</small></button>`).join('')
    || '<p>Nenhum perfil encontrado.</p>';
  document.querySelector('#people-count').textContent = integer.format(matches.length) + ' perfis';
}

function profilesView() {
  const label = view === 'clients' ? 'Clientes' : 'Profissionais';
  const sales = total(data.current.commercial, 'sales');
  const attributed = total(data.listing, 'amount');
  dashboard.innerHTML = `<div class="ranking-summary"><strong>${label} · ${escaped(controls.segment.value || 'Todos os segmentos')}</strong>
    <span>Participação sobre ${money(sales)} em vendas filtradas</span>
    <span>Sem identificação · ${money(sales - attributed)}</span></div>
    <div class="profiles">
    <aside class="panel directory"><h2>${label}</h2>
      <label for="people-search">Buscar por nome<input id="people-search" type="search" autocomplete="off" value="${escaped(search)}"></label>
      <p id="people-count" class="detail"></p><div id="people-list"></div>
    </aside>
    <section id="profile-detail">${person ? profileDetail(data.profile, previous() ? data.previous_profile : null)
      : overview() + '<p class="note">Selecione um nome no ranking para explorar o perfil.</p>'}</section>
  </div>`;
  listProfiles();
  document.querySelector('#people-search').addEventListener('input', event => {
    search = event.target.value;
    listProfiles();
  });
  document.querySelector('#people-list').addEventListener('click', event => {
    const selected = event.target.closest('[data-person]');
    if (selected) selectPerson(selected.dataset.person);
  });
}

function render() {
  if (!data) return;
  for (const input of [startInput, endInput]) {
    input.min = data.first;
    input.max = data.reference;
  }
  if (!startInput.value) startInput.value = data.current.start;
  if (!endInput.value) endInput.value = data.current.cutoff;
  printButton.disabled = false;
  if (profileView()) profilesView();
  else dashboard.innerHTML = view === 'agenda' ? agendaView() : view === 'commercial' ? commercialView() : financeView();
  document.querySelector('#reference').textContent = `Base até ${date(data.reference)}`;
  document.querySelector('#coverage').textContent = range(data.current.start, data.current.cutoff);
  const prior = previous();
  document.querySelector('#baseline').textContent = !controls.compare.checked || !data.previous_bounds ? ''
    : prior ? `Anterior · ${range(prior.start, prior.cutoff)}${data.first > prior.start ? ' · cobertura parcial' : ''}`
      : 'Sem histórico para o período anterior';
}

async function fetchAnalysis(signal, selected = '') {
  const options = new URLSearchParams({ view, period: controls.period.value });
  if (controls.period.value === 'custom') {
    options.set('start', appliedStart);
    options.set('end', appliedEnd);
  }
  if (view !== 'finance') {
    options.set('segment', controls.segment.value);
    options.set('kind', controls.kind.value);
  }
  if (selected) options.set('person', selected);
  if (typeof localAnalysis === 'function') return localAnalysis(options);
  const response = await fetch(`/api/analysis?${options}`, { signal });
  if (!response.ok) {
    throw new Error(response.status === 403
      ? 'Perfis individuais estão disponíveis somente no computador do dashboard.'
      : 'Não foi possível carregar os indicadores. Verifique a base e o servidor.');
  }
  return response.json();
}

async function selectPerson(selected) {
  peopleRequest?.abort();
  peopleRequest = new AbortController();
  const { signal } = peopleRequest;
  printButton.disabled = true;
  person = selected;
  listProfiles();
  const detail = document.querySelector('#profile-detail');
  detail.innerHTML = '<p role="status">Carregando perfil…</p>';
  try {
    const result = await fetchAnalysis(signal, selected);
    if (signal.aborted) return;
    data = result;
    printButton.disabled = false;
    detail.innerHTML = profileDetail(result.profile, previous() ? result.previous_profile : null);
  } catch (error) {
    if (!signal.aborted) detail.innerHTML = `<p role="alert">${escaped(error.message)}</p>`;
  }
}

async function load() {
  request?.abort();
  peopleRequest?.abort();
  request = new AbortController();
  const { signal } = request;
  printButton.disabled = true;
  data = null;
  dashboard.innerHTML = '<p role="status">Carregando indicadores…</p>';
  document.querySelector('#coverage').textContent = '';
  document.querySelector('#baseline').textContent = '';
  try {
    const result = await fetchAnalysis(signal, person);
    if (signal.aborted) return;
    data = result;
    render();
  } catch (error) {
    if (!signal.aborted) dashboard.innerHTML = `<p role="alert">${escaped(error.message)}</p>`;
  }
}

const custom = document.querySelector('#custom');
const startInput = document.querySelector('#start');
const endInput = document.querySelector('#end');
let appliedStart;
let appliedEnd;
custom.addEventListener('submit', event => {
  event.preventDefault();
  if (startInput.value > endInput.value) {
    endInput.setCustomValidity('A data final deve ser igual ou posterior ao início.');
    endInput.reportValidity();
    return;
  }
  appliedStart = startInput.value;
  appliedEnd = endInput.value;
  load();
});
custom.addEventListener('input', () => endInput.setCustomValidity(''));
controls.period.addEventListener('change', () => {
  custom.hidden = controls.period.value !== 'custom';
  if (custom.hidden) load();
  else custom.requestSubmit();
});
for (const control of [controls.segment, controls.kind]) control.addEventListener('change', load);
dashboard.addEventListener('click', event => {
  const filter = event.target.closest('[data-segment]');
  if (filter) {
    controls.segment.value = filter.dataset.segment;
    if (profileView()) controls.kind.value = '';
    load();
  }
  const destination = event.target.closest('[data-view]');
  if (destination) document.querySelector('nav [data-view="' + destination.dataset.view + '"]').click();
});
controls.compare.addEventListener('change', render);
buttons.forEach(button => button.addEventListener('click', () => {
  if (view === button.dataset.view) return;
  view = button.dataset.view;
  person = '';
  search = '';
  buttons.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
  document.querySelectorAll('[data-sales-filter]').forEach(filter => { filter.hidden = view === 'finance'; });
  load();
}));
