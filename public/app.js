
(function(){
  'use strict';

  /* ===== УТИЛИТЫ ===== */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const fmt = n => n.toLocaleString('ru-RU') + ' ₽';
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  /* ===== ДАННЫЕ ===== */
  const svgPH = (label) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="502">' +
    '<rect width="100%" height="100%" fill="#e8e8e4"/>' +
    '<text x="50%" y="50%" font-family="Inter,Arial" font-size="26" fill="#9a9a94" text-anchor="middle" dominant-baseline="middle">' + label + '</text>' +
    '</svg>'
  );

  const IMG = [svgPH('ODDLY')];

  // В каталоге показываются только товары, реально импортированные через админку.
  const PRODUCTS = [];
  const CATS = [];
  const BRANDS = [];

  /* ===== DOM ===== */
  const main   = $('#app');
  const hdr    = $('#hdr');
  const cartEl = $('#cart');
  const badge  = $('#badge');

  /* ===== СОСТОЯНИЕ ===== */
  let cart = [];
  try { cart = JSON.parse(localStorage.getItem('oddly_cart') || '[]'); } catch(e){ cart = []; }
  if (!Array.isArray(cart)) cart = [];

  const state = { query:'', sort:'new', cat:null };

  /* ===== КОРЗИНА ===== */
  function updateBadge(){
    const count = cart.reduce((s, i) => s + i.qty, 0);
    badge.textContent = count;
    badge.classList.toggle('show', count > 0);
  }
  function saveCart(){
    try { localStorage.setItem('oddly_cart', JSON.stringify(cart)); } catch(e){}
  }
  function addToCart(p, size){
    const key = p.id + '|' + (size || '');
    const existing = cart.find(i => i.key === key);
    if (existing) existing.qty++;
    else cart.push({key, id:p.id, name:p.name, brand:p.brand, price:p.price, img:p.img, source_url:p.source_url||"", size:size||null, qty:1});
    saveCart();
    updateBadge();
    badge.classList.remove('show');
    void badge.offsetWidth;
    badge.classList.add('show');
    toast('Добавлено: ' + p.name + (size ? ' · ' + size : ''));
  }
  function removeFromCart(key){
    cart = cart.filter(i => i.key !== key);
    saveCart();
    updateBadge();
    renderCart();
  }
  function renderCart(){
    const total = cart.reduce((s, i) => s + i.price * i.qty, 0);
    cartEl.innerHTML =
      '<div class="cart-head">' +
        '<h2>Сумка</h2>' +
        '<button class="icon-btn" id="cartClose" aria-label="Закрыть">✕</button>' +
      '</div>' +
      '<div class="cart-items">' +
        (cart.length
          ? cart.map(i =>
              '<div class="row">' +
                '<div class="rname"><span>' + esc(i.name) + '</span>' +
                  '<small>' + esc(i.brand) + (i.size ? ' · ' + esc(i.size) : '') + ' · ×' + i.qty + '</small>' +
                '</div>' +
                '<span>' + fmt(i.price * i.qty) + '</span>' +
                '<button class="remove" data-key="' + esc(i.key) + '" aria-label="Удалить">✕</button>' +
              '</div>'
            ).join('')
          : '<div class="cart-empty">Пока пусто</div>') +
      '</div>' +
      '<div class="cart-total"><span>Итого</span><span>' + fmt(total) + '</span></div>' +
      '<button class="btn" id="checkoutBtn" style="width:100%" ' + (cart.length ? '' : 'disabled') + '>' +
        '<span>Оформить</span><span>→</span>' +
      '</button>';
  }
  function checkout(){
    if(!cart.length)return;
    cartEl.innerHTML='<div class="cart-head"><h2>Оформление заказа</h2><button class="icon-btn" id="cartClose" aria-label="Закрыть">✕</button></div>'+
      '<form id="orderForm" class="checkout-form"><p class="checkout-note">СДЭК. Срок и стоимость подтверждаются после оформления заявки.</p>'+
      '<label>Имя<input id="customerName" name="name" autocomplete="name" required maxlength="120"></label>'+
      '<label>Телефон<input id="customerPhone" name="tel" type="tel" autocomplete="tel" inputmode="tel" placeholder="+7 900 000-00-00" required></label>'+
      '<div class="map-tools"><input id="cdekCity" type="search" placeholder="Город для поиска ПВЗ" aria-label="Город поиска пунктов СДЭК"><button type="button" id="findCdek">Найти ПВЗ</button></div>'+
      '<div id="cdekStatus" class="checkout-note" role="status">Загружаем карту…</div><div id="cdek-map" class="pickup-map" role="application" aria-label="Карта пунктов СДЭК"></div>'+
      '<div id="cdekResults" class="cdek-results" aria-live="polite"></div><div class="selected-point" id="selectedPoint">Выбери пункт на карте или укажи адрес вручную.</div>'+
      '<label>Адрес пункта выдачи<input id="pickupAddress" name="pickup_address" autocomplete="street-address" placeholder="Адрес ПВЗ СДЭК" required maxlength="1000"></label>'+
      '<p class="checkout-note">Поиск использует OpenStreetMap и может показывать неполный список. Адрес выбранного пункта будет дополнительно проверен вручную.</p>'+
      '<div class="cart-total"><span>Сумма товаров</span><span>'+fmt(cart.reduce((s,i)=>s+i.price*i.qty,0))+'</span></div>'+
      '<label class="consent"><input id="personalConsent" type="checkbox" required><span>Согласен(на) на обработку персональных данных для оформления и исполнения заказа.</span></label>'+
      '<button class="action" type="submit" id="placeOrder">Отправить заявку</button><p id="orderStatus" role="status"></p></form>';
    let selectedPoint=null;const status=$('#cdekStatus'),selected=$('#selectedPoint'),submit=$('#placeOrder'),cityInput=$('#cdekCity'),addressInput=$('#pickupAddress'),results=$('#cdekResults');
    let cdekMap=null,cdekMarkers=[];
    const loadScript=src=>new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=src;script.async=true;script.onload=resolve;script.onerror=()=>reject(new Error('Не удалось загрузить карту.'));document.head.appendChild(script);});
    const loadStyle=href=>{if(document.querySelector('link[data-cdek-map-style]'))return;const link=document.createElement('link');link.rel='stylesheet';link.href=href;link.dataset.cdekMapStyle='1';document.head.appendChild(link);};
    const escapeHtml=value=>String(value||'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    function chooseCdekPoint(point){selectedPoint={code:'OSM-'+point.osm_type+'-'+point.osm_id,city:cityInput.value.trim(),address:point.display_name,latitude:Number(point.lat),longitude:Number(point.lon),source:'OpenStreetMap'};selected.textContent='Выбран пункт: '+selectedPoint.address;addressInput.value=selectedPoint.address;if(cdekMap)cdekMap.flyTo({center:[selectedPoint.longitude,selectedPoint.latitude],zoom:16,duration:0});}
    async function findCdekPoints(){
      const city=cityInput.value.trim();if(city.length<2){status.textContent='Введи название города.';return;}
      status.textContent='Ищем пункты СДЭК…';results.textContent='';
      try{
        const url='https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=30&q='+encodeURIComponent('СДЭК '+city);
        const response=await fetch(url,{headers:{'Accept-Language':'ru'}});if(!response.ok)throw new Error('Сервис поиска временно недоступен.');
        const data=await response.json(),points=data.filter(p=>/сдэк|cdek/i.test((p.name||'')+' '+(p.display_name||''))&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lon)));
        results.innerHTML=points.length?points.map((p,i)=>'<button type="button" class="cdek-result" data-cdek-index="'+i+'"><strong>'+escapeHtml(p.name||'Пункт СДЭК')+'</strong><span>'+escapeHtml(p.display_name)+'</span></button>').join(''):'Пункты не найдены. Укажи адрес вручную.';
        results.querySelectorAll('[data-cdek-index]').forEach(button=>button.addEventListener('click',()=>chooseCdekPoint(points[Number(button.dataset.cdekIndex)])));
        cdekMarkers.forEach(marker=>marker.remove());cdekMarkers=[];
        if(points.length&&cdekMap){const bounds=new maplibregl.LngLatBounds();points.forEach(point=>{const marker=new maplibregl.Marker().setLngLat([Number(point.lon),Number(point.lat)]).setPopup(new maplibregl.Popup({offset:18}).setText(point.display_name)).addTo(cdekMap);marker.getElement().addEventListener('click',()=>chooseCdekPoint(point));cdekMarkers.push(marker);bounds.extend([Number(point.lon),Number(point.lat)]);});cdekMap.fitBounds(bounds,{padding:35,duration:0,maxZoom:14});}
        status.textContent='Найдено отмеченных пунктов: '+points.length+'. Источник — OpenStreetMap.';
      }catch(error){status.textContent=error.message||'Не удалось найти пункты СДЭК.';}
    }
    (async()=>{try{
      loadStyle('https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.1/dist/maplibre-gl.css');
      await loadScript('https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.1/dist/maplibre-gl.js');
      if(!window.maplibregl)throw new Error('Карта не загрузилась.');
      cdekMap=new maplibregl.Map({container:'cdek-map',style:'https://tiles.openfreemap.org/styles/positron',center:[37.618423,55.751244],zoom:10,attributionControl:true});
      cdekMap.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
      cdekMap.on('load',()=>{status.textContent='Введи город или укажи адрес вручную.';$('#findCdek').addEventListener('click',findCdekPoints);cityInput.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();findCdekPoints();}});setTimeout(()=>cdekMap.resize(),100);});
      cdekMap.on('error',event=>{if(event?.error)status.textContent='Не удалось загрузить карту. Адрес можно вписать вручную.';});
    }catch(error){status.textContent=error.message||'Не удалось запустить карту. Адрес можно вписать вручную.';}})();
    $('#orderForm').addEventListener('submit',async e=>{
      e.preventDefault();if(!e.currentTarget.reportValidity())return;
      const phone=$('#customerPhone').value.trim(),digits=phone.replace(/\D/g,'');
      if(digits.length<10){$('#orderStatus').textContent='Укажи телефон минимум из 10 цифр.';return;}
      const address=addressInput.value.trim();if(!address){$('#orderStatus').textContent='Укажи адрес пункта выдачи.';return;}
      submit.disabled=true;$('#orderStatus').textContent='Сохраняем заявку…';
      const data={customer_name:$('#customerName').value.trim(),phone,pickup_point:address,delivery_method:'СДЭК',payment_method:'Оплата после подтверждения заказа',personal_data_consent:$('#personalConsent').checked,comment:selectedPoint?'Выбранный объект OpenStreetMap: '+JSON.stringify(selectedPoint):'Адрес ПВЗ введён вручную.',items:cart.map(i=>({id:i.id,qty:i.qty,size:i.size||null}))};
      try{const response=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await response.json();if(!response.ok)throw new Error(result.error||'Не удалось оформить заказ.');cart=[];saveCart();updateBadge();cartEl.close();toast(result.message||'Заявка сохранена.');}
      catch(error){$('#orderStatus').textContent=error.message;submit.disabled=false;}
    });
  }

  /* ===== ТОСТ ===== */
  let toastTimer;
  function toast(msg){
    $$('.toast').forEach(t => t.remove());
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    document.body.appendChild(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.classList.add('out');
      setTimeout(() => t.remove(), 300);
    }, 2200);
  }

  /* ===== ШАПКА ===== */

  /* ===== КАРТОЧКА ===== */
  function cardHTML(p){return '<a class="card" href="#product-'+p.id+'"><div class="thumb"><img src="'+esc(p.img)+'" alt="'+esc(p.name)+'" loading="lazy"></div><div class="card-copy"><span class="card-brand">'+esc(p.brand)+'</span><span class="card-name">'+esc(p.name)+'</span><span class="card-price">'+fmt(p.price)+'</span></div></a>';}
  function home(){
    const photo=p=>p?'<a class="hero-photo" href="#product-'+p.id+'"><img src="'+esc(p.img)+'" alt="'+esc(p.name)+'"></a>':'<div class="hero-photo"><div class="hero-placeholder">ODDLY</div></div>';
    main.innerHTML='<section class="hero"><div class="hero-copy"><span class="eyebrow">ODDLY / CURATED FASHION</span><h1>Тихая форма</h1><p>Независимые марки и вещи с характером. Отобранные без лишнего шума.</p><a class="text-link" href="#catalog">Смотреть каталог →</a></div>'+photo(PRODUCTS[0])+photo(PRODUCTS[1])+'</section><div class="section-heading"><h2>Новое</h2><a href="#catalog">Весь каталог →</a></div><div class="grid">'+(PRODUCTS.length?PRODUCTS.slice(0,8).map(cardHTML).join(''):'<div class="empty">Каталог пока пуст. Добавь товары через админку.</div>')+'</div>';
  }
  function catalog(cat){
    state.cat=cat||null;state.query='';
    main.innerHTML='<div class="section-heading"><h2>Каталог</h2><span id="count"></span></div><div class="catalog-tools"><label class="search"><input id="q" type="search" placeholder="Поиск по названию или бренду" aria-label="Поиск"></label><select id="sort" aria-label="Сортировка"><option value="new">Сначала новые</option><option value="price-asc">Цена ↑</option><option value="price-desc">Цена ↓</option><option value="name">По названию</option></select></div><div class="category-filter" id="categoryFilter"></div><div class="grid" id="grid"></div>';
    const q=$('#q'),sort=$('#sort');q.addEventListener('input',()=>{state.query=q.value;renderGrid();});sort.value=state.sort;sort.addEventListener('change',()=>{state.sort=sort.value;renderGrid();});renderCategoryFilter();renderGrid();
  }
  function renderCategoryFilter(){
    const wrap=$('#categoryFilter');if(!wrap)return;const cats=['Все',...CATS];
    wrap.innerHTML=cats.map(cat=>'<button type="button" data-category="'+(cat==='Все'?'':esc(cat))+'" class="'+((cat==='Все'&&!state.cat)||(cat===state.cat)?'active':'')+'">'+esc(cat)+'</button>').join('');
    wrap.querySelectorAll('[data-category]').forEach(button=>button.addEventListener('click',()=>{state.cat=button.dataset.category||null;renderCategoryFilter();renderGrid();}));
  }
  function renderGrid(){
    const grid=$('#grid'),count=$('#count');if(!grid)return;
    let list=PRODUCTS.filter(p=>{const q=state.query.trim().toLowerCase();if(q&&!(p.name.toLowerCase().includes(q)||p.brand.toLowerCase().includes(q)))return false;if(state.cat&&p.cat!==state.cat)return false;return true;});
    if(state.sort==='price-asc')list.sort((a,b)=>a.price-b.price);else if(state.sort==='price-desc')list.sort((a,b)=>b.price-a.price);else if(state.sort==='name')list.sort((a,b)=>a.name.localeCompare(b.name,'ru'));else list.sort((a,b)=>b.id-a.id);
    if(count)count.textContent=list.length+' '+plural(list.length,['вещь','вещи','вещей']);
    grid.innerHTML=list.length?list.map(cardHTML).join(''):'<div class="empty">'+(PRODUCTS.length?'Ничего не найдено.':'Каталог пока пуст. Добавь товары через админку.')+'</div>';
  }
  function plural(n,forms){const n10=n%10,n100=n%100;if(n10===1&&n100!==11)return forms[0];if(n10>=2&&n10<=4&&(n100<10||n100>=20))return forms[1];return forms[2];}
  function product(id){
    const p=PRODUCTS.find(x=>x.id===id);if(!p){home();return;}
    main.innerHTML='<div class="pdp"><img src="'+esc(p.img)+'" alt="'+esc(p.name)+'"><div class="info"><span class="brand">'+esc(p.brand)+'</span><h1>'+esc(p.name)+'</h1><div class="price">'+fmt(p.price)+'</div>'+
      (p.sizes.length?'<div class="sizes" role="group" aria-label="Размер">'+p.sizes.map(s=>'<button type="button" data-size="'+esc(s)+'" aria-pressed="false">'+esc(s)+'</button>').join('')+'</div>':'')+
      '<button class="action" id="addBtn" '+(p.sizes.length>1?'disabled':'')+'>Добавить в сумку</button>'+(p.description?'<details open><summary>Описание</summary><p>'+esc(p.description)+'</p></details>':'')+
      '<details><summary>Доставка</summary><p>СДЭК. Срок и стоимость подтверждаются после оформления заявки.</p></details></div></div>';
    let selected=p.sizes.length===1?p.sizes[0]:null;const addBtn=$('#addBtn');
    $$('.sizes button',main).forEach(button=>button.addEventListener('click',()=>{$$('.sizes button',main).forEach(item=>item.setAttribute('aria-pressed','false'));button.setAttribute('aria-pressed','true');selected=button.dataset.size;addBtn.disabled=false;}));
    addBtn.addEventListener('click',()=>{if(p.sizes.length>1&&!selected)return;addToCart(p,selected);});
  }
  function brands(){main.innerHTML='<div class="section-heading"><h2>Бренды</h2></div><div class="info-page">'+(BRANDS.length?BRANDS.map(b=>'<p><a href="#catalog">'+esc(b)+'</a></p>').join(''):'<p>Бренды появятся вместе с товарами в каталоге.</p>')+'</div>';}
  function infoPage(key){
    const pages={delivery:['Доставка','Доставка осуществляется через СДЭК. Срок и стоимость подтверждаются после оформления заявки. Покупатель выбирает пункт выдачи либо указывает адрес вручную.'],sizes:['Размеры','Доступные размеры указаны в карточке каждого товара. Если у товара несколько размеров, перед добавлением в сумку необходимо выбрать один.'],contacts:['Контакты','После отправки заявки мы свяжемся с покупателем по указанному телефону для подтверждения заказа.'],editorial:['ODDLY','Курируемая подборка независимых брендов и дизайнерских вещей.'],partners:['Партнёрам','По вопросам сотрудничества используйте контактный канал ODDLY.']};
    const page=pages[key]||pages.editorial;main.innerHTML='<section class="info-page"><h1>'+page[0]+'</h1><p>'+page[1]+'</p><p><a href="#catalog">Вернуться в каталог →</a></p></section>';
  }

  /* ===== ГЛОБАЛЬНЫЕ ОБРАБОТЧИКИ  /* ===== ГЛОБАЛЬНЫЕ ОБРАБОТЧИКИ (делегирование) ===== */
  document.addEventListener('click', (e) => {
    const rm = e.target.closest('.remove');
    if (rm) {
      e.preventDefault();
      removeFromCart(rm.dataset.key);
      return;
    }
    if (e.target.closest('#cartClose')) {
      cartEl.close();
      return;
    }
    if (e.target.closest('#checkoutBtn')) {
      checkout();
      return;
    }
  });

  $('#cb').addEventListener('click', () => {
    renderCart();
    if (typeof cartEl.showModal === 'function') cartEl.showModal();
    else cartEl.setAttribute('open','');
  });

  /* ===== РОУТЕР ===== */
  function route(){
    const h = (location.hash || '#home').slice(1);

    if (h === 'home' || h === '' || h === 'menu') home();
    else if (h === 'catalog') catalog();
    else if (h.startsWith('catalog-')) catalog(decodeURIComponent(h.slice(8)));
    else if (h.startsWith('product-')) {
      const id = Number(h.slice(8));
      if (Number.isFinite(id)) product(id);
      else home();
    }
    else if (h === 'brands') brands();
    else if (['delivery','sizes','contacts','editorial','partners'].includes(h)) infoPage(h);
    else home();

    window.scrollTo(0, 0);

    let title = 'ODDLY — независимая мода';
    if (h === 'catalog') title = 'ODDLY — каталог';
    else if (h.startsWith('catalog-')) title = 'ODDLY — ' + decodeURIComponent(h.slice(8));
    else if (h === 'brands') title = 'ODDLY — бренды';
    else if (h.startsWith('product-')) title = 'ODDLY — товар';
    document.title = title;
  }

  window.addEventListener('hashchange', route);

  /* ===== ИМПОРТИРОВАННЫЕ ТОВАРЫ ODDLY =====
     Адрес backend и токен настраиваются на admin-import.html.
     Публичный каталог не требует административного токена. */
  (async function loadImportedProducts(){
    try{
      const response=await fetch('/api/catalog',{cache:'no-store'});if(!response.ok)throw new Error('HTTP '+response.status);
      const data=await response.json(),imported=Array.isArray(data.products)?data.products:[];
      imported.forEach(p=>{
        if(!p||!p.id||!p.name||!Number.isFinite(Number(p.price))||PRODUCTS.some(existing=>existing.id===Number(p.id)))return;
        PRODUCTS.push({id:Number(p.id),name:String(p.name),brand:String(p.brand||'ODDLY'),price:Number(p.price),cat:String(p.cat||'Одежда'),img:String(p.img||svgPH('ODDLY')),sizes:Array.isArray(p.sizes)?p.sizes:[],source_url:String(p.source_url||''),description:String(p.description||'')});
        if(!CATS.includes(String(p.cat||'Одежда')))CATS.push(String(p.cat||'Одежда'));
        if(!BRANDS.includes(String(p.brand||'ODDLY')))BRANDS.push(String(p.brand||'ODDLY'));
      });
      if(location.hash.startsWith('#catalog'))catalog(location.hash.startsWith('#catalog-')?decodeURIComponent(location.hash.slice(8)):null);else route();
    }catch(error){console.warn('ODDLY catalog unavailable:',error);}
  })();

  /* ===== СТАРТ ===== */
  updateBadge();
  route();

})();
