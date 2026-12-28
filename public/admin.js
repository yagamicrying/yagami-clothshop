
(() => {
  const $ = s => document.querySelector(s);
  const base = $('#apiBase'), token = $('#token'), status = $('#status'), results = $('#results');
  base.value = window.location.origin;
  function headers(){ return {'Content-Type':'application/json','x-admin-token':token.value.trim()}; }
  function api(path, options={}) {
    const root = base.value.trim().replace(/\/$/,'');
    if (!root) throw new Error('Сначала укажи адрес backend.');
    return fetch(root + path, {...options, headers:{...headers(),...(options.headers||{})}});
  }
  function esc(v){return String(v ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
  function card(p,i){
    const image = p.image ? '<img src="'+esc(p.image)+'" alt="" loading="lazy">' : '<div class="empty">Нет изображения</div>';
    return '<article class="card">'+image+'<div class="card-body"><h2>'+esc(p.title)+'</h2><div class="meta">'+esc(p.seller || 'Продавец не указан')+' · '+(p.soldCount ?? '—')+' продаж</div><div class="price">Цена поставщика: '+esc(p.sourcePrice || 'не указана')+'</div><div class="card-actions"><label>Цена ODDLY, ₽<input type="number" min="1" step="1" value="'+(p.amount ? Math.ceil(p.amount*100) : 3990)+'" id="retail-'+i+'"></label><label>Категория<input id="cat-'+i+'" value="Одежда"></label><label>Размеры / варианты<input id="sizes-'+i+'" placeholder="S, M, L или One size"></label><button data-import="'+i+'">Импортировать в ODDLY</button></div></div></article>';
  }
  const ticketList=$('#ticketList'), ticketStatus=$('#ticketStatus');
  const statuses=['Новый','Закупка','Заказан у поставщика','Отправлен','Доставлен','Отменён'];
  function ticketCard(t){
    const date=t.created_at ? new Date(t.created_at.replace(' ','T')+'Z').toLocaleString('ru-RU') : 'Дата не указана';
    const items=(t.items||[]).map(i=>'<div class="ticket-item">'+(i.image?'<img src="'+esc(i.image)+'" alt="">':'')+'<div><strong>'+esc(i.name)+'</strong><div class="meta">'+esc(i.brand)+' · '+esc(i.size||'без размера')+' · '+esc(i.qty)+' шт. · '+esc(i.price)+' ₽</div>'+(i.source_url?'<a href="'+esc(i.source_url)+'" target="_blank" rel="noopener">Открыть товар у поставщика</a>':'<span class="meta">Ссылка поставщика не сохранена</span>')+'</div></div>').join('');
    return '<article class="ticket"><div><h2>Заказ '+esc(String(t.id).slice(0,8).toUpperCase())+' · '+''+'</h2><div class="ticket-meta">'+esc(date)+'</div><p><strong>Точка получения:</strong> '+esc(t.address)+'</p><p><strong>Доставка:</strong> '+esc(t.delivery_method)+' · <strong>Оплата:</strong> '+esc(t.payment_method)+'</p>'+(t.comment?'<p><strong>Комментарий:</strong> '+esc(t.comment)+'</p>':'')+'<div class="ticket-items">'+items+'</div><strong>Итого: '+esc(t.total)+' ₽</strong></div><div class="ticket-side"><label>Статус закупки<select data-ticket-status="'+esc(t.id)+'">'+statuses.map(s=>'<option '+(s===t.status?'selected':'')+'>'+s+'</option>').join('')+'</select></label><small class="ticket-meta">ID: '+esc(t.id)+'</small></div></article>';
  }
  async function loadTickets(){
    ticketStatus.textContent='Загружаем тикеты…'; ticketList.innerHTML='';
    try{
      const response=await api('/api/tickets'); const data=await response.json();
      if(!response.ok) throw new Error(data.error||'Не удалось загрузить тикеты.');
      const tickets=data.tickets||[]; $('#ticketCount').textContent=tickets.length?'('+tickets.length+')':'';
      ticketList.innerHTML=tickets.length?tickets.map(ticketCard).join(''):'<div class="empty">Пока нет заказов.</div>';
      ticketStatus.textContent='Всего тикетов: '+tickets.length;
    }catch(error){ticketStatus.textContent=error.message;ticketList.innerHTML='<div class="empty">Не удалось загрузить тикеты.</div>';}
  }
  document.querySelectorAll('[data-tab]').forEach(button=>button.addEventListener('click',()=>{
    document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b===button));
    const tickets=button.dataset.tab==='tickets'; $('#importsPanel').hidden=tickets; $('#ticketsPanel').hidden=!tickets;
    if(tickets) loadTickets();
  }));
  $('#refreshTickets').addEventListener('click',loadTickets);
  ticketList.addEventListener('change',async e=>{
    const select=e.target.closest('[data-ticket-status]'); if(!select)return;
    select.disabled=true;
    try{
      const response=await api('/api/tickets/'+encodeURIComponent(select.dataset.ticketStatus),{method:'PATCH',body:JSON.stringify({status:select.value})});
      const data=await response.json(); if(!response.ok) throw new Error(data.error||'Не удалось обновить статус.');
      ticketStatus.textContent='Статус обновлён.';
    }catch(error){ticketStatus.textContent=error.message;loadTickets();}
    finally{select.disabled=false;}
  });
  let current = [];
  $('#searchForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('#searchBtn').disabled = true; status.textContent = 'Ищем товары…'; results.innerHTML = '';
    try {
      const r = await api('/api/search?q='+encodeURIComponent($('#query').value.trim()));
      const data = await r.json(); if (!r.ok) throw new Error(data.error || 'Ошибка поиска');
      current = data.products || [];
      results.innerHTML = current.length ? current.map(card).join('') : '<div class="empty">По этому запросу ничего не найдено.</div>';
      status.textContent = 'Найдено товаров: '+current.length+'. Перед импортом проверь цену, варианты и доставку на AliExpress.';
    } catch(err){status.textContent = err.message;results.innerHTML='<div class="empty">Не удалось загрузить результаты.</div>';}
    finally{$('#searchBtn').disabled=false;}
  });
  results.addEventListener('click', async e => {
    const button = e.target.closest('[data-import]'); if(!button) return;
    const i = Number(button.dataset.import), p = current[i]; if(!p) return;
    const retail = Number($('#retail-'+i).value), category = $('#cat-'+i).value.trim();
    if(!Number.isFinite(retail)||retail<=0){status.textContent='Укажи корректную розничную цену.';return;}
    button.disabled=true;button.textContent='Сохраняем…';
    try{
      const detailResponse = await api('/api/product?url='+encodeURIComponent(p.url));
      const detailData = await detailResponse.json();
      if(!detailResponse.ok) throw new Error(detailData.error || 'Не удалось получить карточку товара');
      const detail = detailData.product || {};
      const sizes = $('#sizes-'+i).value.split(',').map(x=>x.trim()).filter(Boolean);
      const payload = {...detail,title:detail.title||p.title,image:detail.image||p.image,source_url:detail.source_url||p.url,source_price:detail.source_price||p.sourcePrice,currency:detail.currency||p.currency,seller:detail.seller||p.seller,retail_price:retail,category,sizes};
      const saveResponse = await api('/api/import',{method:'POST',body:JSON.stringify(payload)});
      const saved = await saveResponse.json(); if(!saveResponse.ok) throw new Error(saved.error || 'Не удалось импортировать товар');
      button.textContent='Добавлено'; status.textContent=saved.message;
    }catch(err){button.disabled=false;button.textContent='Повторить импорт';status.textContent=err.message;}
  });
})();
