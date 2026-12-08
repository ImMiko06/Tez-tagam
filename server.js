'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const db = require('./database');
const ROOT = __dirname;
const PORT = Number(process.env.PORT || 4173);
const statusLabels = ['Received','Preparing','Ready for pickup','On the way','Delivered','Cancelled'];
let restaurants = [];
let menu = [];
let couriers = [];
let initialization;
function send(res, code, data) {
  res.status(code).set({'Cache-Control':'no-store'}).json(data);
}
function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; if (raw.length > 65536) { reject(new Error('Слишком большой запрос.')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { reject(new Error('Некорректные данные запроса.')); } });
    req.on('error', reject);
  });
}
function clean(value, max = 200) { return String(value || '').trim().replace(/[<>]/g, '').slice(0, max); }
function sessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) return process.env.SESSION_SECRET;
  throw new Error('Добавьте SESSION_SECRET длиной не менее 32 символов в переменные окружения.');
}
function createToken(subject, role) {
  const payload = Buffer.from(JSON.stringify({sub:subject,role,exp:Math.floor(Date.now()/1000)+60*60})).toString('base64url');
  const signature = crypto.createHmac('sha256',sessionSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function tokenSubject(req, roles) {
  const token=(req.headers.authorization || '').replace(/^Bearer\s+/i,'');
  const [payload,signature,...extra]=token.split('.');
  if (!payload || !signature || extra.length) return null;
  const expected=crypto.createHmac('sha256',sessionSecret()).update(payload).digest();
  let supplied;
  try { supplied=Buffer.from(signature,'base64url'); } catch { return null; }
  if (supplied.length!==expected.length || !crypto.timingSafeEqual(supplied,expected)) return null;
  try {
    const data=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
    return (Array.isArray(roles) ? roles.includes(data.role) : data.role===roles) && data.sub && data.exp>Date.now()/1000 ? data.sub : null;
  } catch { return null; }
}
function currentCourier(req) { return tokenSubject(req,'courier'); }
function currentAdmin(req) { return tokenSubject(req,'admin'); }
function currentRestaurant(req) { return tokenSubject(req,'restaurant'); }
function currentCustomer(req) { return tokenSubject(req,'customer'); }
function localized(item, lang, kind) {
  const l=['en','kk'].includes(lang)?lang:'ru';
  if (kind==='dish') { const cats={kazakh:{ru:'Казахская кухня',kk:'Қазақ асханасы',en:'Kazakh'},'central-asian':{ru:'Центральноазиатская кухня',kk:'Орталық Азия асханасы',en:'Central Asian'},noodles:{ru:'Лагман и лапша',kk:'Лағман және кеспе',en:'Lagman & noodles'},'rice-hot-meals':{ru:'Плов и горячее',kk:'Палау және ыстық тағамдар',en:'Rice & hot meals'},soups:{ru:'Супы',kk:'Сорпалар',en:'Soups'},georgian:{ru:'Грузинская кухня',kk:'Грузин асханасы',en:'Georgian'},japanese:{ru:'Японская кухня',kk:'Жапон асханасы',en:'Japanese'},sushi:{ru:'Роллы и суши',kk:'Роллдар мен суши',en:'Sushi'},korean:{ru:'Корейская кухня',kk:'Корей асханасы',en:'Korean'},burgers:{ru:'Бургеры',kk:'Бургерлер',en:'Burgers'},'chicken-combos':{ru:'Курица и комбо',kk:'Тауық және комбо',en:'Chicken & combos'},grill:{ru:'Донер и гриль',kk:'Дөнер және гриль',en:'Doner & grill'},'hot-meals':{ru:'Горячее',kk:'Ыстық тағамдар',en:'Hot meals'},rice:{ru:'Плов и рис',kk:'Палау және күріш',en:'Plov & rice'},'home-style':{ru:'Домашняя кухня',kk:'Үй тағамдары',en:'Home-style'},snacks:{ru:'Закуски',kk:'Тіскебасарлар',en:'Snacks'},sets:{ru:'Сеты',kk:'Жиынтықтар',en:'Sets'}}; return {...item,name:item[`name_${l}`] || item.name,desc:item[`description_${l}`] || item.desc,description:item[`description_${l}`] || item.description,category:cats[item.category_key]?.[l] || item.category}; }
  return {...item,name:item[`name_${l}`] || item.name,cuisine:item[`cuisine_${l}`] || item.cuisine,area:item[`area_${l}`] || item.area};
}
async function reloadCatalog() {
  const catalog=await db.getCatalog();
  restaurants=catalog.restaurants.filter(x=>!x.is_hidden).map(x=>({...x, name:x.name, cuisine:x.cuisine, area:x.area}));
  const activeRestaurantIds=new Set(restaurants.map(x=>x.id));
  menu=catalog.dishes.filter(x=>!x.is_hidden && activeRestaurantIds.has(x.restaurantId || x.restaurant_id)).map(x=>({...x,restaurantId:x.restaurantId || x.restaurant_id,restaurant:x.restaurant || x.restaurant_name}));
  couriers=await db.listCouriers();
}
function validateCatalog(body, type) {
  const max=(v,n)=>typeof v==='string' && v.trim().length>0 && v.length<=n && !/[<>]/.test(v);
  const optional=(v,n)=>v==null || v==='' || (typeof v==='string' && v.length<=n && !/[<>]/.test(v));
  if (type==='dish') {
    if (!max(body.name,120) || !max(body.description || body.desc || '',500) || body.price===null || body.price==='' || !Number.isInteger(Number(body.price)) || Number(body.price)<0 || !['Казахская кухня','Центральноазиатская кухня','Лагман и лапша','Плов и горячее','Супы','Грузинская кухня','Японская кухня','Роллы и суши','Корейская кухня','Бургеры','Курица и комбо','Донер и гриль','Горячее','Плов и рис','Домашняя кухня','Закуски','Сеты'].includes(body.category) || !max(body.restaurantId,100)) return 'Проверьте название, описание, ресторан, категорию и цену.';
    if (body.photo && (!/^https:\/\//i.test(body.photo) || body.photo.length>1000)) return 'Фото должно быть HTTPS-ссылкой.';
    if (!optional(body.tag,80) || !optional(body.emoji,12) || (body.bg && !/^#[0-9a-f]{3,8}$/i.test(body.bg))) return 'Проверьте метку, эмодзи и цвет карточки.';
    if (!['name_en','name_kk','description_en','description_kk'].every(k=>optional(body[k],500))) return 'Проверьте длину и содержимое переводов.';
  } else if (!max(body.name,120) || !max(body.cuisine,120) || !max(body.area,160) || !optional(body.tag,80) || !optional(body.emoji,12) || (body.bg && !/^#[0-9a-f]{3,8}$/i.test(body.bg)) || (body.url && !/^https:\/\//i.test(body.url)) || (body.logo && !/^https:\/\//i.test(body.logo)) || (body.cover && !/^https:\/\//i.test(body.cover)) || !['name_en','name_kk','cuisine_en','cuisine_kk','area_en','area_kk'].every(k=>optional(body[k],200))) return 'Проверьте название, кухню, район и переводы.';
  return null;
}
function requireCourier(req, res) {
  const courierId = currentCourier(req);
  if (!courierId) { send(res, 401, {error:'Войдите в аккаунт курьера.'}); return null; }
  const courier=couriers.find((x) => x.id === courierId) || null;
  if (!courier) send(res,401,{error:'Сессия курьера недействительна. Войдите снова.'});
  return courier;
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({limit:'64kb'}));
app.use(express.static(path.join(ROOT,'public'),{index:'index.html',fallthrough:true,etag:false,maxAge:0}));
app.use(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  try {
    await ensureInitialized();
    if (req.method === 'GET' && pathname === '/api/menu') { const lang=url.searchParams.get('lang')||'ru'; const items=menu.map(x=>localized(x,lang,'dish')); return send(res,200,{items,categories:['Все',...new Set(items.map(x=>x.category))]}); }
    if (req.method === 'GET' && pathname === '/api/restaurants') { const lang=url.searchParams.get('lang')||'ru'; return send(res,200,{restaurants:restaurants.map(x=>localized(x,lang,'restaurant'))}); }

    if (req.method === 'POST' && (pathname === '/api/admin/login' || pathname === '/api/staff/login')) {
      const body=await readBody(req); const email=clean(body.email,160).toLowerCase();
      const isAdmin=pathname==='/api/admin/login';
      if(!isAdmin){const lock=await db.getLoginLock(email);if(lock?.locked_until && new Date(lock.locked_until).getTime()>Date.now()) return send(res,429,{error:'Слишком много попыток. Попробуйте через 15 минут.'});}
      const table=isAdmin?'admins':'restaurant_staff'; const account=await db.findCredential(table,email);
      let valid=Boolean(account && account.isActive && typeof body.password==='string');
      if(valid){const candidate=crypto.scryptSync(body.password,account.salt,64);const expected=Buffer.from(account.passwordHash,'hex');valid=candidate.length===expected.length && crypto.timingSafeEqual(candidate,expected);}
      if(!valid){if(isAdmin)return send(res,401,{error:'Неверная почта или пароль.'});const failed=await db.recordLoginFailure(email);return send(res,failed.locked_until?429:401,{error:failed.locked_until?'Слишком много попыток. Попробуйте через 15 минут.':'Неверная почта или пароль.'});}
      await db.clearLoginFailures(email); const role=table==='admins'?'admin':'restaurant';
      return send(res,200,{token:createToken(account.id,role),user:{id:account.id,name:account.name,email:account.email,restaurantId:account.restaurantId}});
    }

    if (req.method === 'GET' && pathname === '/api/search') {
      const q=clean(url.searchParams.get('q'),100); if(q.length<2) return send(res,200,{dishes:[],restaurants:[],orders:[]});
      const types=(url.searchParams.get('types')||'dishes,restaurants').split(',').filter(x=>['dishes','restaurants','orders'].includes(x));
      const adminId=currentAdmin(req), customerId=currentCustomer(req);
      if(types.includes('orders')&&!adminId&&!customerId) return send(res,401,{error:'Войдите, чтобы искать заказы.'});
      const result=await db.searchAll(q,url.searchParams.get('lang')||'ru',customerId,Boolean(adminId),types); const lang=url.searchParams.get('lang')||'ru'; if(result.dishes)result.dishes=result.dishes.map(x=>localized(x,lang,'dish')); if(result.restaurants)result.restaurants=result.restaurants.map(x=>localized(x,lang,'restaurant')); return send(res,200,result);
    }

    if (pathname.startsWith('/api/admin/')) {
      const adminId=currentAdmin(req); if(!adminId) return send(res,401,{error:'Требуется вход администратора.'});
      const route=pathname.slice('/api/admin/'.length);
      if(req.method==='GET' && ['restaurants','dishes','orders','couriers','staff'].includes(route)) return send(res,200,{items:await db.listAdmin(route)});
      const adminOrder=route.match(/^orders\/([A-Z0-9-]+)\/status$/i);
      if(adminOrder && req.method==='PATCH'){const order=await db.getOrder(adminOrder[1]);if(!order)return send(res,404,{error:'Заказ не найден.'});const b=await readBody(req);const allowed=order.status==='Received'?['Preparing','Cancelled']:order.status==='Preparing'?['Ready for pickup','Cancelled']:[];if(!allowed.includes(b.status)||!statusLabels.includes(b.status))return send(res,409,{error:'Недопустимый переход статуса.'});return send(res,200,{order:await db.updateStatus(order.id,b.status)});}
      if(req.method==='POST' && route==='restaurants') { const b=await readBody(req); const err=validateCatalog(b,'restaurant'); if(err)return send(res,400,{error:err}); const id=clean(b.id,100)||`RST-${crypto.randomBytes(5).toString('hex')}`; await db.saveRestaurant(b,id,adminId); await reloadCatalog(); return send(res,201,{item:id}); }
      if(req.method==='POST' && route==='dishes') { const b=await readBody(req); const err=validateCatalog(b,'dish'); if(err)return send(res,400,{error:err}); const id=clean(b.id,100)||`DISH-${crypto.randomBytes(5).toString('hex')}`; await db.saveDish(b,id,adminId); await reloadCatalog(); return send(res,201,{item:id}); }
      const update=route.match(/^(restaurants|dishes)\/([A-Za-z0-9_-]+)$/);
      if(update && req.method==='PUT') { const b=await readBody(req); const kind=update[1]==='dishes'?'dish':'restaurant'; const err=validateCatalog(b,kind); if(err)return send(res,400,{error:err}); if(kind==='dish')await db.saveDish(b,update[2],adminId);else await db.saveRestaurant(b,update[2],adminId);await reloadCatalog();return send(res,200,{ok:true}); }
      if(update && req.method==='DELETE') { const kind=update[1]==='dishes'?'dish':'restaurant'; try{await db.deleteCatalog(kind,update[2],adminId);}catch(e){if(e.code==='HAS_DISHES')return send(res,409,{error:e.message});throw e;} await reloadCatalog();return send(res,200,{ok:true}); }
      if(req.method==='POST' && route==='couriers') { const b=await readBody(req); if(!b.name||b.name.length>100||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email||'')||typeof b.password!=='string'||b.password.length<8)return send(res,400,{error:'Укажите имя, email и пароль от 8 символов.'});const salt=crypto.randomBytes(16).toString('hex');const passwordHash=crypto.scryptSync(b.password,salt,64).toString('hex');const id=`COU-${crypto.randomBytes(5).toString('hex')}`;await db.createCourier({id,name:clean(b.name,100),email:clean(b.email,160).toLowerCase(),salt,passwordHash});await reloadCatalog();return send(res,201,{id}); }
      if(req.method==='POST' && route==='staff') { const b=await readBody(req);if(!b.name||b.name.length>100||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email||'')||!b.restaurantId||typeof b.password!=='string'||b.password.length<8)return send(res,400,{error:'Укажите имя, email, ресторан и пароль от 8 символов.'});const salt=crypto.randomBytes(16).toString('hex');const passwordHash=crypto.scryptSync(b.password,salt,64).toString('hex');const id=`STA-${crypto.randomBytes(5).toString('hex')}`;const item=await db.createStaff({id,name:clean(b.name,100),email:clean(b.email,160).toLowerCase(),restaurantId:clean(b.restaurantId,100),salt,passwordHash});await db.audit(adminId,'create','restaurant_staff',id);return send(res,201,{item}); }
      const staffRole=route.match(/^staff\/([A-Za-z0-9_-]+)\/role$/);
      if(staffRole && req.method==='PATCH'){const b=await readBody(req);if(b.role!=='courier')return send(res,400,{error:'Поддерживается перевод сотрудника ресторана в роль courier.'});try{await db.changeStaffRole(staffRole[1],b.role,adminId);}catch(e){if(e.code==='NOT_FOUND')return send(res,404,{error:e.message});throw e;}await reloadCatalog();return send(res,200,{ok:true,role:'courier'});}
      const staffUpdate=route.match(/^staff\/([A-Za-z0-9_-]+)$/);
      if(staffUpdate && req.method==='PATCH'){const b=await readBody(req);if(!b.restaurantId)return send(res,400,{error:'Выберите ресторан.'});await db.updateStaffRestaurant(staffUpdate[1],clean(b.restaurantId,100),adminId);return send(res,200,{ok:true});}
      const reset=route.match(/^(couriers|staff)\/([A-Za-z0-9_-]+)\/password$/);
      if(reset && req.method==='PATCH') {const b=await readBody(req);if(typeof b.password!=='string'||b.password.length<8)return send(res,400,{error:'Пароль должен содержать минимум 8 символов.'});const salt=crypto.randomBytes(16).toString('hex');const hash=crypto.scryptSync(b.password,salt,64).toString('hex');await db.resetCredential(reset[1]==='staff'?'restaurant_staff':'couriers',reset[2],salt,hash);await db.audit(adminId,'reset-password',reset[1],reset[2]);if(reset[1]==='couriers')await reloadCatalog();return send(res,200,{ok:true});}
      const deactivate=route.match(/^couriers\/([A-Za-z0-9_-]+)$/);
      if(deactivate && req.method==='PATCH'){await db.pool.query('UPDATE couriers SET is_active=FALSE WHERE id=$1',[deactivate[1]]);await db.audit(adminId,'deactivate','courier',deactivate[1]);await reloadCatalog();return send(res,200,{ok:true});}
      return send(res,404,{error:'Маршрут администратора не найден.'});
    }

    if (pathname.startsWith('/api/restaurant/')) {
      const staffId=currentRestaurant(req); if(!staffId)return send(res,401,{error:'Войдите в кабинет ресторана.'});
      const staff=await db.pool.query('SELECT id,name,email,restaurant_id FROM restaurant_staff WHERE id=$1 AND is_active=TRUE',[staffId]);if(!staff.rowCount)return send(res,401,{error:'Учётная запись ресторана неактивна.'});
      if(req.method==='GET'&&pathname==='/api/restaurant/orders'){const all=await db.getOrders();const orders=all.filter(o=>o.items.some(i=>i.restaurantId===staff.rows[0].restaurant_id));return send(res,200,{orders});}
      const m=pathname.match(/^\/api\/restaurant\/orders\/([A-Z0-9-]+)$/i);if(m&&req.method==='GET'){const order=await db.getOrder(m[1]);if(!order)return send(res,404,{error:'Заказ не найден.'});if(!order.items.some(i=>i.restaurantId===staff.rows[0].restaurant_id))return send(res,403,{error:'Заказ относится к другому ресторану.'});return send(res,200,{order});}if(m&&req.method==='PATCH'){const order=await db.getOrder(m[1]);if(!order)return send(res,404,{error:'Заказ не найден.'});if(!order.items.some(i=>i.restaurantId===staff.rows[0].restaurant_id))return send(res,403,{error:'Заказ относится к другому ресторану.'});const b=await readBody(req);const allowed=order.status==='Received'?['Preparing','Cancelled']:order.status==='Preparing'?['Ready for pickup','Cancelled']:[];if(!allowed.includes(b.status))return send(res,409,{error:'Недопустимый переход статуса.'});return send(res,200,{order:await db.updateStatus(order.id,b.status)});}
      return send(res,404,{error:'Маршрут ресторана не найден.'});
    }

    if (req.method === 'POST' && pathname === '/api/users/register') {
      const body = await readBody(req);
      const name = clean(body.name,100);
      const email = clean(body.email,160).toLowerCase();
      const phone = clean(body.phone,32);
      const phoneDigits=phone.replace(/\D/g,'');
      if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phoneDigits.length < 10 || phoneDigits.length > 15 || typeof body.password !== 'string' || !/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/.test(body.password)) {
        return send(res,400,{error:'Укажите имя, корректную почту, телефон и пароль от 8 символов: нужны строчная и заглавная латинские буквы и цифра.'});
      }
      const salt = crypto.randomBytes(16).toString('hex');
      // The server assigns customer IDs; the browser never chooses primary keys.
      const customer = {id:`CUS-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,name,email,phone,salt,passwordHash:crypto.scryptSync(body.password,salt,64).toString('hex')};
      try {
        const saved = await db.createCustomer(customer);
        const token = createToken(saved.id,'customer');
        return send(res,201,{token,customer:saved});
      } catch (error) {
        if (error.code === '23505' && error.constraint === 'customers_phone_digits_unique_idx') return send(res,409,{error:'Аккаунт с таким номером телефона уже зарегистрирован.'});
        if (error.code === '23505') return send(res,409,{error:'Покупатель с такой электронной почтой уже зарегистрирован.'});
        throw error;
      }
    }

    if (req.method === 'POST' && pathname === '/api/users/login') {
      const body = await readBody(req);
      const email = clean(body.email,160).toLowerCase();
      const lock = await db.getLoginLock(email);
      if (lock?.locked_until && new Date(lock.locked_until).getTime() > Date.now()) return send(res,429,{error:'Слишком много попыток. Попробуйте снова через 15 минут.'});
      const customer = await db.findCustomerByEmail(email);
      if (!customer || typeof body.password !== 'string') {
        const failed = await db.recordLoginFailure(email);
        return send(res,failed.locked_until?429:401,{error:failed.locked_until?'Слишком много попыток. Попробуйте снова через 15 минут.':'Неверная почта или пароль.'});
      }
      const candidate = crypto.scryptSync(body.password,customer.salt,64);
      const expected = Buffer.from(customer.passwordHash,'hex');
      if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate,expected)) {
        const failed = await db.recordLoginFailure(email);
        return send(res,failed.locked_until?429:401,{error:failed.locked_until?'Слишком много попыток. Попробуйте снова через 15 минут.':'Неверная почта или пароль.'});
      }
      await db.clearLoginFailures(email);
      const token = createToken(customer.id,'customer');
      return send(res,200,{token,customer:{id:customer.id,name:customer.name,email:customer.email,phone:customer.phone,createdAt:customer.createdAt}});
    }

    if (pathname.startsWith('/api/users/')) {
      const customerId = currentCustomer(req);
      if (!customerId) return send(res,401,{error:'Войдите в аккаунт покупателя.'});
      if (req.method === 'POST' && pathname === '/api/users/password') {
        const body = await readBody(req);
        const currentPassword=body.currentPassword;
        const newPassword=body.newPassword;
        if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword !== body.confirmPassword) {
          return send(res,400,{error:'Заполните текущий пароль и дважды укажите новый пароль одинаково.'});
        }
        if (!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/.test(newPassword)) {
          return send(res,400,{error:'Новый пароль: 8–128 символов, латинские заглавные и строчные буквы и цифра.'});
        }
        const credentials=await db.getCustomerCredentials(customerId);
        if (!credentials) return send(res,404,{error:'Аккаунт не найден.'});
        const candidate=crypto.scryptSync(currentPassword,credentials.salt,64);
        const expected=Buffer.from(credentials.passwordHash,'hex');
        if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate,expected)) {
          return send(res,401,{error:'Текущий пароль указан неверно.'});
        }
        const salt=crypto.randomBytes(16).toString('hex');
        const passwordHash=crypto.scryptSync(newPassword,salt,64).toString('hex');
        await db.updateCustomerPassword(customerId,salt,passwordHash);
        return send(res,200,{message:'Пароль успешно изменён.'});
      }
      if (req.method === 'GET' && pathname === '/api/users/me') {
        const customer = await db.getCustomer(customerId);
        return customer ? send(res,200,{customer}) : send(res,404,{error:'Аккаунт не найден.'});
      }
      if (req.method === 'GET' && pathname === '/api/users/orders') return send(res,200,{orders:await db.getCustomerOrders(customerId)});
      return send(res,404,{error:'Маршрут аккаунта не найден.'});
    }

    if (req.method === 'POST' && pathname === '/api/orders') {
      const body = await readBody(req);
      const customer = {name:clean(body.customer?.name,80), phone:clean(body.customer?.phone,32), address:clean(body.customer?.address,240)};
      const lat=body.deliveryLocation?.lat,lng=body.deliveryLocation?.lng;
      const customerId = currentCustomer(req);
      if (!customerId) return send(res,401,{error:'Войдите или зарегистрируйтесь перед оформлением заказа.'});
      if (!customer.name || !customer.phone || !customer.address) return send(res, 400, {error:'Укажите имя, телефон и адрес доставки.'});
      if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < 42.9 || lat > 43.55 || lng < 76.45 || lng > 77.45) return send(res,400,{error:'Выберите точку доставки в зоне Алматы на карте.'});
      if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) return send(res, 400, {error:'Корзина пуста или содержит ошибку.'});
      const lines = [];
      for (const raw of body.items) {
        const dish = menu.find((x) => x.id === raw.id);
        const quantity = Number(raw.quantity);
        if (!dish || !Number.isInteger(quantity) || quantity < 1 || quantity > 30) return send(res, 400, {error:'Некорректная позиция в заказе. Проверьте корзину.'});
        lines.push({id:dish.id, name:dish.name, restaurant:dish.restaurant, restaurantId:dish.restaurantId, price:Number(dish.price), quantity});
      }
      const subtotal = lines.reduce((sum, x) => sum + x.price * x.quantity, 0);
      const now = new Date().toISOString();
      const order = {id:`TT-${crypto.randomBytes(8).toString('hex').toUpperCase()}`, customer, customerId, deliveryLocation:{lat,lng}, items:lines, subtotal, deliveryFee:700,
        total:subtotal + 700, status:'Received', statusHistory:[{status:'Received',at:now}], createdAt:now};
      return send(res, 201, {order:await db.createOrder(order)});
    }

    if (req.method === 'POST' && pathname === '/api/courier/login') {
      const body = await readBody(req);
      const email = clean(body.email,160).toLowerCase();
      const lock = await db.getLoginLock(email);
      if (lock?.locked_until && new Date(lock.locked_until).getTime() > Date.now()) return send(res,429,{error:'Слишком много попыток. Попробуйте снова через 15 минут.'});
      const courier = couriers.find((x) => x.email.toLowerCase() === email);
      if (!courier || typeof body.password !== 'string') {
        const failed = await db.recordLoginFailure(email);
        return send(res,failed.locked_until?429:401,{error:failed.locked_until?'Слишком много попыток. Попробуйте снова через 15 минут.':'Неверная почта или пароль.'});
      }
      const candidate = crypto.scryptSync(body.password,courier.salt,64);
      const expected = Buffer.from(courier.passwordHash,'hex');
      if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate,expected)) {
        const failed = await db.recordLoginFailure(email);
        return send(res,failed.locked_until?429:401,{error:failed.locked_until?'Слишком много попыток. Попробуйте снова через 15 минут.':'Неверная почта или пароль.'});
      }
      await db.clearLoginFailures(email);
      const token = createToken(courier.id,'courier');
      return send(res,200,{token,courier:{id:courier.id,name:courier.name,email:courier.email}});
    }

    if (pathname.startsWith('/api/courier/')) {
      const courier = requireCourier(req,res);
      if (!courier) return;
      if (req.method === 'GET' && pathname === '/api/courier/me') return send(res,200,{courier:{id:courier.id,name:courier.name,email:courier.email}});
      if (req.method === 'GET' && pathname === '/api/courier/orders') {
        const orders = await db.getOrders();
        return send(res,200,{available:orders.filter((o) => o.status === 'Ready for pickup' && !o.courierId),mine:orders.filter((o) => o.courierId === courier.id)});
      }
      const claim = pathname.match(/^\/api\/courier\/orders\/([A-Z0-9-]+)\/claim$/i);
      if (claim && req.method === 'POST') {
        const existing = await db.getOrder(claim[1]);
        if (!existing) return send(res,404,{error:'Заказ не найден.'});
        const order = await db.claimOrder(existing.id,courier);
        if (!order) return send(res,409,{error:'Заказ уже принят другим курьером или ещё не готов.'});
        return send(res,200,{order});
      }
      const courierUpdate = pathname.match(/^\/api\/courier\/orders\/([A-Z0-9-]+)\/status$/i);
      if (courierUpdate && req.method === 'PATCH') {
        const order = await db.getOrder(courierUpdate[1]);
        if (!order) return send(res,404,{error:'Заказ не найден.'});
        if (order.courierId !== courier.id) return send(res,403,{error:'Этот заказ не назначен вашему аккаунту.'});
        const body = await readBody(req);
        const allowed = order.status === 'Ready for pickup' ? ['On the way','Cancelled'] : order.status === 'On the way' ? ['Delivered','Cancelled'] : [];
        if (!allowed.includes(body.status)) return send(res,409,{error:'Этот статус сейчас нельзя установить.'});
        return send(res,200,{order:await db.updateStatus(order.id,body.status)});
      }
      return send(res,404,{error:'Маршрут курьера не найден.'});
    }

    if (req.method === 'GET' && pathname === '/api/orders') { const admin=currentAdmin(req); const staff=currentRestaurant(req); if(!admin&&!staff){if(currentCustomer(req))return send(res,403,{error:'Покупателям доступен только список собственных заказов.'});return send(res,401,{error:'Требуется вход ресторана или администратора.'});} if(staff){const row=await db.pool.query('SELECT restaurant_id FROM restaurant_staff WHERE id=$1 AND is_active=TRUE',[staff]);if(!row.rowCount)return send(res,401,{error:'Сессия недействительна.'});const all=await db.getOrders();return send(res,200,{orders:all.filter(o=>o.items.some(i=>i.restaurantId===row.rows[0].restaurant_id))});} return send(res,200,{orders:await db.getOrders()}); }
    const orderMatch = pathname.match(/^\/api\/orders\/([A-Z0-9-]+)$/i);
    if (orderMatch && req.method === 'GET') {
      const admin=currentAdmin(req); const staff=currentRestaurant(req); const customer=currentCustomer(req); if(!admin&&!staff&&!customer)return send(res,401,{error:'Требуется авторизация.'});
      const order = await db.getOrder(orderMatch[1]);
      if(!order)return send(res,404,{error:'Заказ не найден. Проверьте его номер.'}); if(customer && order.customerId!==customer)return send(res,403,{error:'Это не ваш заказ.'}); if(staff){const row=await db.pool.query('SELECT restaurant_id FROM restaurant_staff WHERE id=$1',[staff]);if(!row.rowCount||!order.items.some(i=>i.restaurantId===row.rows[0].restaurant_id))return send(res,403,{error:'Нет доступа к этому заказу.'});} return send(res,200,{order});
    }
    if (orderMatch && req.method === 'PATCH') {
      const admin=currentAdmin(req); const staff=currentRestaurant(req); if(!admin&&!staff){if(currentCustomer(req))return send(res,403,{error:'Покупателям нельзя изменять статусы заказов.'});return send(res,401,{error:'Требуется вход ресторана или администратора.'});}
      const order = await db.getOrder(orderMatch[1]);
      if (!order) return send(res,404,{error:'Заказ не найден.'});
      if(staff){const row=await db.pool.query('SELECT restaurant_id FROM restaurant_staff WHERE id=$1 AND is_active=TRUE',[staff]);if(!row.rowCount||!order.items.some(i=>i.restaurantId===row.rows[0].restaurant_id))return send(res,403,{error:'Нет доступа к этому заказу.'});}
      const body = await readBody(req);
      const allowed = order.status === 'Received' ? ['Preparing','Cancelled'] : order.status === 'Preparing' ? ['Ready for pickup','Cancelled'] : [];
      if (!allowed.includes(body.status) || !statusLabels.includes(body.status)) return send(res,409,{error:'Этот статус сейчас нельзя установить в кабинете ресторана.'});
      return send(res,200,{order:await db.updateStatus(order.id,body.status)});
    }
    if (pathname.startsWith('/api/')) return send(res,404,{error:'Маршрут API не найден.'});
    return send(res,404,{error:'Маршрут API не найден.'});
  } catch (error) {
    if (!res.headersSent) send(res,500,{error:'Сервер не смог выполнить запрос.'});
    console.error(error);
  }
});

async function ensureInitialized() {
  if (!initialization) {
    initialization=(async()=>{
      if (process.env.VERCEL && !process.env.DATABASE_URL) throw new Error('Добавьте DATABASE_URL с подключением к PostgreSQL в Vercel.');
      if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) throw new Error('Добавьте SESSION_SECRET длиной не менее 32 символов.');
      await db.initialize();
      await reloadCatalog();
    })();
  }
  return initialization;
}

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const badJson=error?.type==='entity.parse.failed';
  send(res,badJson?400:500,{error:badJson?'Некорректный JSON в запросе.':'Сервер не смог выполнить запрос.'});
  if (!badJson) console.error(error);
});

async function start() {
  try {
    await ensureInitialized();
    app.listen(PORT,'127.0.0.1',() => console.log(`Tez Tagam is running at http://127.0.0.1:${PORT} (PostgreSQL)`));
  } catch (error) {
    console.error('Не удалось подключиться к PostgreSQL. Проверьте .env и запущенную службу PostgreSQL.',error.message);
    process.exitCode = 1;
  }
}
if (require.main === module) start();
module.exports = app;
