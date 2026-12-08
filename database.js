'use strict';

const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool(process.env.DATABASE_URL ? {
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000,
} : {
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'teztagam',
  user: process.env.PGUSER || 'tez_tagam_app',
  password: process.env.PGPASSWORD,
  max: 10,
});
const root = __dirname;
const seed = (file) => JSON.parse(fs.readFileSync(path.join(root, 'data', file), 'utf8'));

async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function saveOrder(client, order) {
  const inserted = await client.query(
    `INSERT INTO orders (id, customer_name, customer_phone, customer_address, delivery_lat, delivery_lng, subtotal, delivery_fee, total, status, customer_id, courier_id, courier_name, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [order.id, order.customer.name, order.customer.phone, order.customer.address,
      order.deliveryLocation?.lat ?? null, order.deliveryLocation?.lng ?? null, order.subtotal,
      order.deliveryFee, order.total, order.status, order.customerId || null, order.courierId || null, order.courierName || null, order.createdAt]
  );
  if (!inserted.rowCount) return;
  for (const item of order.items) {
    await client.query(
      `INSERT INTO order_items (order_id,dish_id,dish_name,restaurant_id,restaurant_name,price,quantity)
       VALUES ($1,(SELECT id FROM dishes WHERE id=$2),$3,(SELECT id FROM restaurants WHERE id=$4),$5,$6,$7)`,
      [order.id, item.id || null, item.name, item.restaurantId || null, item.restaurant || 'Ресторан', item.price, item.quantity]
    );
  }
  for (const event of order.statusHistory || [{ status: order.status, at: order.createdAt }]) {
    await client.query(
      'INSERT INTO order_status_history (order_id,status,changed_at) VALUES ($1,$2,$3)',
      [order.id, event.status, event.at]
    );
  }
}

async function initialize() {
  await pool.query(fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8'));

  const restaurants = seed('restaurants.json');
  const restaurantCount = Number((await pool.query('SELECT COUNT(*)::int AS count FROM restaurants')).rows[0].count);
  if (restaurantCount === 0) {
    for (const r of restaurants) {
      await pool.query(
        `INSERT INTO restaurants (id,name,cuisine,area,delivery,emoji,bg,tag,url,logo,cover,name_en,name_kk,cuisine_en,cuisine_kk,area_en,area_kk)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (id) DO NOTHING`,
        [r.id,r.name,r.cuisine,r.area,r.delivery,r.emoji,r.bg,r.tag,r.url,r.logo || null,r.cover || null,r.name_en || r.name,r.name_kk || r.name,r.cuisine_en || r.cuisine,r.cuisine_kk || r.cuisine,r.area_en || r.area,r.area_kk || r.area]
      );
    }
  } else {
    for (const r of restaurants) {
      await pool.query(
        `UPDATE restaurants SET name_en=COALESCE(name_en,$2),name_kk=COALESCE(name_kk,$3),
         cuisine_en=COALESCE(cuisine_en,$4),cuisine_kk=COALESCE(cuisine_kk,$5),
         area_en=COALESCE(area_en,$6),area_kk=COALESCE(area_kk,$7) WHERE id=$1`,
        [r.id,r.name_en || r.name,r.name_kk || r.name,r.cuisine_en || r.cuisine,r.cuisine_kk || r.cuisine,r.area_en || r.area,r.area_kk || r.area]
      );
    }
  }

  const dishes = seed('menu.json');
  if (restaurantCount === 0) {
    for (const d of dishes) {
      await pool.query(
        `INSERT INTO dishes (id,restaurant_id,name,category,price,rating,emoji,bg,tag,description,photo,name_en,name_kk,description_en,description_kk,category_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (id) DO NOTHING`,
        [d.id,d.restaurantId,d.name,d.category,Number(d.price),Number(d.rating || 4.8),d.emoji,d.bg,d.tag,d.desc,d.photo || null,d.name_en || d.name,d.name_kk || d.name,d.description_en || d.desc,d.description_kk || d.desc,d.category_key || String(d.category).toLowerCase().replace(/[^a-z0-9]+/g,'-')]
      );
    }
  } else {
    for (const d of dishes) {
      await pool.query(
        `UPDATE dishes SET name_en=COALESCE(name_en,$2),name_kk=COALESCE(name_kk,$3),
         description_en=COALESCE(description_en,$4),description_kk=COALESCE(description_kk,$5),
         category=CASE WHEN category_key IS NULL THEN $6 ELSE category END,
         category_key=COALESCE(category_key,$7) WHERE id=$1`,
        [d.id,d.name_en || d.name,d.name_kk || d.name,d.description_en || d.desc,d.description_kk || d.desc,d.category,d.category_key || String(d.category).toLowerCase().replace(/[^a-z0-9]+/g,'-')]
      );
    }
  }

  const courierCount = Number((await pool.query('SELECT COUNT(*)::int AS count FROM couriers')).rows[0].count);
  if (courierCount === 0) {
    for (const c of seed('couriers.json')) {
      await pool.query(
        'INSERT INTO couriers (id,name,email,salt,password_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING',
        [c.id,c.name,c.email,c.salt,c.passwordHash]
      );
    }
  }

  const existing = await pool.query('SELECT COUNT(*)::int AS count FROM orders');
  if (existing.rows[0].count === 0) {
    const oldOrders = seed('orders.json');
    await withTransaction(async (client) => {
      for (const order of oldOrders) await saveOrder(client, order);
    });
    console.log(`Imported ${oldOrders.length} existing orders into PostgreSQL.`);
  }
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const existingAdmin = await pool.query('SELECT id FROM admins WHERE LOWER(email)=LOWER($1)', [process.env.ADMIN_EMAIL]);
    if (!existingAdmin.rowCount) {
      const crypto = require('node:crypto');
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = crypto.scryptSync(process.env.ADMIN_PASSWORD, salt, 64).toString('hex');
      await pool.query('INSERT INTO admins(id,email,name,salt,password_hash) VALUES($1,$2,$3,$4,$5)', [`ADM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`, process.env.ADMIN_EMAIL.toLowerCase(), 'Administrator', salt, passwordHash]);
    }
  }
  return { restaurants, dishes };
}

async function loadOrder(id, executor = pool) {
  const result = await executor.query('SELECT * FROM orders WHERE id=$1', [id]);
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const [items, history] = await Promise.all([
    executor.query('SELECT dish_id,dish_name,restaurant_id,restaurant_name,price,quantity FROM order_items WHERE order_id=$1 ORDER BY id', [id]),
    executor.query('SELECT status,changed_at FROM order_status_history WHERE order_id=$1 ORDER BY changed_at,id', [id]),
  ]);
  return {
    id: row.id,
    customerId: row.customer_id || undefined,
    customer: { name: row.customer_name, phone: row.customer_phone, address: row.customer_address },
    deliveryLocation: row.delivery_lat != null && row.delivery_lng != null ? {lat:Number(row.delivery_lat),lng:Number(row.delivery_lng)} : undefined,
    items: items.rows.map((x) => ({ id: x.dish_id, name: x.dish_name, restaurantId: x.restaurant_id, restaurant: x.restaurant_name, price: x.price, quantity: x.quantity })),
    subtotal: row.subtotal, deliveryFee: row.delivery_fee, total: row.total, status: row.status,
    statusHistory: history.rows.map((x) => ({ status: x.status, at: x.changed_at.toISOString() })),
    createdAt: row.created_at.toISOString(), courierId: row.courier_id || undefined, courierName: row.courier_name || undefined,
  };
}

async function getOrders() {
  const rows = await pool.query('SELECT id FROM orders ORDER BY created_at DESC');
  return Promise.all(rows.rows.map((x) => loadOrder(x.id)));
}
async function getOrder(id) { return loadOrder(id); }
async function createOrder(order) {
  await withTransaction((client) => saveOrder(client, order));
  return getOrder(order.id);
}
async function updateStatus(id, status) {
  return withTransaction(async (client) => {
    const updated = await client.query('UPDATE orders SET status=$2 WHERE id=$1 RETURNING id', [id, status]);
    if (!updated.rowCount) return null;
    await client.query('INSERT INTO order_status_history (order_id,status) VALUES ($1,$2)', [id, status]);
    return loadOrder(id, client);
  });
}
async function claimOrder(id, courier) {
  return withTransaction(async (client) => {
    const updated = await client.query(
      `UPDATE orders SET courier_id=$2,courier_name=$3 WHERE id=$1 AND status='Ready for pickup' AND courier_id IS NULL RETURNING id`,
      [id,courier.id,courier.name]
    );
    if (!updated.rowCount) return null;
    return loadOrder(id, client);
  });
}
async function listCouriers() {
  const result = await pool.query('SELECT id,name,email,salt,password_hash AS "passwordHash" FROM couriers WHERE is_active=TRUE ORDER BY id');
  return result.rows;
}
async function createCustomer(customer) {
  const result = await pool.query(
    `INSERT INTO customers (id,full_name,email,phone,password_salt,password_hash)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id,full_name AS name,email,phone,created_at AS "createdAt"`,
    [customer.id,customer.name,customer.email,customer.phone,customer.salt,customer.passwordHash]
  );
  return result.rows[0];
}
async function findCustomerByEmail(email) {
  const result = await pool.query(
    `SELECT id,full_name AS name,email,phone,password_salt AS salt,password_hash AS "passwordHash",created_at AS "createdAt"
     FROM customers WHERE email=$1`, [email]
  );
  return result.rows[0] || null;
}
async function getCustomerCredentials(id) {
  const result = await pool.query(
    'SELECT id,password_salt AS salt,password_hash AS "passwordHash" FROM customers WHERE id=$1',[id]
  );
  return result.rows[0] || null;
}
async function updateCustomerPassword(id, salt, passwordHash) {
  const result = await pool.query(
    'UPDATE customers SET password_salt=$2,password_hash=$3 WHERE id=$1 RETURNING id',[id,salt,passwordHash]
  );
  return result.rowCount > 0;
}
async function getCustomer(id) {
  const result = await pool.query('SELECT id,full_name AS name,email,phone,created_at AS "createdAt" FROM customers WHERE id=$1',[id]);
  return result.rows[0] || null;
}
async function getCustomerOrders(id) {
  const result = await pool.query('SELECT id FROM orders WHERE customer_id=$1 ORDER BY created_at DESC',[id]);
  return Promise.all(result.rows.map((x) => loadOrder(x.id)));
}
async function getLoginLock(email) {
  const result = await pool.query('SELECT attempt_count, window_started_at, locked_until FROM login_attempts WHERE email=$1',[email]);
  return result.rows[0] || null;
}
async function recordLoginFailure(email) {
  const result = await pool.query(
    `INSERT INTO login_attempts(email,attempt_count,window_started_at,locked_until) VALUES ($1,1,NOW(),NULL)
     ON CONFLICT(email) DO UPDATE SET
       attempt_count=CASE WHEN login_attempts.window_started_at < NOW()-INTERVAL '15 minutes' THEN 1 ELSE login_attempts.attempt_count+1 END,
       window_started_at=CASE WHEN login_attempts.window_started_at < NOW()-INTERVAL '15 minutes' THEN NOW() ELSE login_attempts.window_started_at END,
       locked_until=CASE WHEN (CASE WHEN login_attempts.window_started_at < NOW()-INTERVAL '15 minutes' THEN 1 ELSE login_attempts.attempt_count+1 END)>=5 THEN NOW()+INTERVAL '15 minutes' ELSE NULL END
     RETURNING attempt_count,locked_until`,[email]);
  return result.rows[0];
}
async function clearLoginFailures(email) { await pool.query('DELETE FROM login_attempts WHERE email=$1',[email]); }
async function getCatalog() {
  const [restaurants,dishes] = await Promise.all([
    pool.query('SELECT * FROM restaurants ORDER BY name'),
    pool.query('SELECT d.id,d.name,d.name_en,d.name_kk,d.restaurant_id AS "restaurantId",r.name AS restaurant,d.category,d.category_key,d.price,d.rating::text,d.emoji,d.bg,d.tag,d.description AS "desc",d.description_en,d.description_kk,d.photo,d.is_hidden FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id ORDER BY d.id'),
  ]);
  return { restaurants: restaurants.rows, dishes: dishes.rows };
}

module.exports = { pool, initialize, getCatalog, listCouriers, createCustomer, findCustomerByEmail, getCustomerCredentials, updateCustomerPassword, getCustomer, getCustomerOrders, getLoginLock, recordLoginFailure, clearLoginFailures, getOrders, getOrder, createOrder, updateStatus, claimOrder };

async function findCredential(table, email) {
  if (!['admins','restaurant_staff'].includes(table)) throw new Error('Invalid credential table');
  const restaurantField = table === 'restaurant_staff' ? 'restaurant_id AS \"restaurantId\"' : 'NULL::text AS \"restaurantId\"';
  const result = await pool.query(`SELECT id,name,email,salt,password_hash AS \"passwordHash\",${restaurantField},is_active AS \"isActive\" FROM ${table} WHERE LOWER(email)=LOWER($1)`, [email]);
  return result.rows[0] || null;
}
async function listAdmin(entity) {
  const queries = {
    restaurants: 'SELECT * FROM restaurants ORDER BY name',
    dishes: 'SELECT d.*,r.name AS restaurant_name FROM dishes d LEFT JOIN restaurants r ON r.id=d.restaurant_id ORDER BY d.name',
    orders: 'SELECT id FROM orders ORDER BY created_at DESC',
    couriers: 'SELECT id,name,email,is_active AS "isActive" FROM couriers ORDER BY name',
    staff: 'SELECT s.id,s.name,s.email,s.restaurant_id AS "restaurantId",r.name AS restaurant,s.is_active AS "isActive" FROM restaurant_staff s JOIN restaurants r ON r.id=s.restaurant_id ORDER BY s.name'
  };
  if (!queries[entity]) throw new Error('Unknown admin entity');
  const result = await pool.query(queries[entity]);
  if (entity === 'orders') return Promise.all(result.rows.map(x => loadOrder(x.id)));
  return result.rows;
}
async function audit(adminId, action, entity, entityId) {
  await pool.query('INSERT INTO admin_audit_log(admin_id,action,entity,entity_id) VALUES($1,$2,$3,$4)', [adminId,action,entity,String(entityId || '')]);
}
async function saveRestaurant(data, id, adminId) {
  const result = await pool.query(`INSERT INTO restaurants(id,name,cuisine,area,delivery,emoji,bg,tag,url,logo,cover,name_en,name_kk,cuisine_en,cuisine_kk,area_en,area_kk,is_hidden)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
    ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,cuisine=EXCLUDED.cuisine,area=EXCLUDED.area,delivery=EXCLUDED.delivery,emoji=EXCLUDED.emoji,bg=EXCLUDED.bg,tag=EXCLUDED.tag,url=EXCLUDED.url,logo=EXCLUDED.logo,cover=EXCLUDED.cover,name_en=EXCLUDED.name_en,name_kk=EXCLUDED.name_kk,cuisine_en=EXCLUDED.cuisine_en,cuisine_kk=EXCLUDED.cuisine_kk,area_en=EXCLUDED.area_en,area_kk=EXCLUDED.area_kk,is_hidden=EXCLUDED.is_hidden RETURNING *`,
    [id,data.name,data.cuisine,data.area,data.delivery || '30–45 мин',data.emoji || '🍽️',data.bg || '#eee',data.tag || '',data.url || '',data.logo || null,data.cover || null,data.name_en || data.name,data.name_kk || data.name,data.cuisine_en || data.cuisine,data.cuisine_kk || data.cuisine,data.area_en || data.area,data.area_kk || data.area,Boolean(data.is_hidden)]);
  await audit(adminId,id ? 'upsert' : 'create','restaurant',id);
  return result.rows[0];
}
async function saveDish(data, id, adminId) {
  const result = await pool.query(`INSERT INTO dishes(id,restaurant_id,name,category,price,rating,emoji,bg,tag,description,photo,name_en,name_kk,description_en,description_kk,category_key,is_hidden)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
    ON CONFLICT(id) DO UPDATE SET restaurant_id=EXCLUDED.restaurant_id,name=EXCLUDED.name,category=EXCLUDED.category,price=EXCLUDED.price,rating=EXCLUDED.rating,emoji=EXCLUDED.emoji,bg=EXCLUDED.bg,tag=EXCLUDED.tag,description=EXCLUDED.description,photo=EXCLUDED.photo,name_en=EXCLUDED.name_en,name_kk=EXCLUDED.name_kk,description_en=EXCLUDED.description_en,description_kk=EXCLUDED.description_kk,category_key=EXCLUDED.category_key,is_hidden=EXCLUDED.is_hidden RETURNING *`,
    [id,data.restaurantId,data.name,data.category,Number(data.price),Number(data.rating || 4.8),data.emoji || '🍽️',data.bg || '#eee',data.tag || '',data.description || data.desc || '',data.photo || null,data.name_en || data.name,data.name_kk || data.name,data.description_en || data.description || '',data.description_kk || data.description || '',data.category_key || ({'Казахская кухня':'kazakh','Центральноазиатская кухня':'central-asian','Лагман и лапша':'noodles','Плов и горячее':'rice-hot-meals','Супы':'soups','Грузинская кухня':'georgian','Японская кухня':'japanese','Роллы и суши':'sushi','Корейская кухня':'korean','Бургеры':'burgers','Курица и комбо':'chicken-combos','Донер и гриль':'grill','Горячее':'hot-meals','Плов и рис':'rice','Домашняя кухня':'home-style','Закуски':'snacks','Сеты':'sets'}[data.category] || 'other'),Boolean(data.is_hidden)]);
  await audit(adminId,id ? 'upsert' : 'create','dish',id);
  return result.rows[0];
}
async function deleteCatalog(entity, id, adminId) {
  if (entity === 'restaurant') {
    const count = await pool.query('SELECT COUNT(*)::int AS n FROM dishes WHERE restaurant_id=$1', [id]);
    if (count.rows[0].n) throw Object.assign(new Error('Нельзя удалить ресторан: сначала удалите или скройте его блюда.'), {code:'HAS_DISHES'});
    await pool.query('DELETE FROM restaurants WHERE id=$1', [id]);
  } else if (entity === 'dish') await pool.query('DELETE FROM dishes WHERE id=$1', [id]);
  else throw new Error('Unsupported delete');
  await audit(adminId,'delete',entity,id);
}
async function createStaff(data) {
  const result = await pool.query('INSERT INTO restaurant_staff(id,email,name,salt,password_hash,restaurant_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,email,name,restaurant_id AS "restaurantId"', [data.id,data.email,data.name,data.salt,data.passwordHash,data.restaurantId]);
  return result.rows[0];
}
async function createCourier(data) {
  const result = await pool.query('INSERT INTO couriers(id,name,email,salt,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING id,name,email', [data.id,data.name,data.email,data.salt,data.passwordHash]);
  return result.rows[0];
}
async function resetCredential(table,id,salt,passwordHash) {
  if (!['couriers','restaurant_staff'].includes(table)) throw new Error('Invalid table');
  await pool.query(`UPDATE ${table} SET salt=$2,password_hash=$3 WHERE id=$1`,[id,salt,passwordHash]);
}
async function searchAll(q, lang, customerId, isAdmin, types) {
  const term = `%${q.trim().replace(/\s+/g,' ')}%`;
  const output = {};
  if (types.includes('dishes')) {
    const r = await pool.query(`SELECT d.id,d.name,d.name_en,d.name_kk,d.description,d.description_en,d.description_kk,d.category,d.category_key,d.price,d.restaurant_id AS "restaurantId",r.name AS restaurant FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.is_hidden=FALSE AND r.is_hidden=FALSE AND (d.name ILIKE $1 OR COALESCE(d.name_en,'') ILIKE $1 OR COALESCE(d.name_kk,'') ILIKE $1 OR d.description ILIKE $1 OR COALESCE(d.description_en,'') ILIKE $1 OR COALESCE(d.description_kk,'') ILIKE $1 OR d.category ILIKE $1 OR COALESCE(d.category_key,'') ILIKE $1 OR (CASE d.category_key WHEN 'kazakh' THEN 'Kazakh Казахская кухня Қазақ асханасы' WHEN 'central-asian' THEN 'Central Asian Центральноазиатская кухня Орталық Азия асханасы' WHEN 'noodles' THEN 'Lagman & noodles Лагман и лапша Лағман және кеспе' WHEN 'rice-hot-meals' THEN 'Rice & hot meals Плов и горячее Палау және ыстық тағамдар' WHEN 'korean' THEN 'Korean Корейская кухня Корей асханасы' WHEN 'georgian' THEN 'Georgian Грузинская кухня Грузин асханасы' WHEN 'soups' THEN 'Soups Супы Сорпалар' WHEN 'japanese' THEN 'Japanese Японская кухня Жапон асханасы' WHEN 'sushi' THEN 'Sushi Роллы и суши Роллдар мен суши' WHEN 'burgers' THEN 'Burgers Бургеры Бургерлер' WHEN 'chicken-combos' THEN 'Chicken & combos Курица и комбо Тауық және комбо' WHEN 'grill' THEN 'Grill Донер и гриль Дөнер және гриль' WHEN 'hot-meals' THEN 'Hot meals Горячее Ыстық тағамдар' WHEN 'rice' THEN 'Plov & rice Плов и рис Палау және күріш' WHEN 'home-style' THEN 'Home-style Домашняя кухня Үй тағамдары' WHEN 'snacks' THEN 'Snacks Закуски Тіскебасарлар' WHEN 'sets' THEN 'Sets Сеты Жиынтықтар' ELSE '' END) ILIKE $1 OR r.name ILIKE $1 OR COALESCE(r.name_en,'') ILIKE $1 OR COALESCE(r.name_kk,'') ILIKE $1) ORDER BY d.name LIMIT 20`,[term]);
    output.dishes = r.rows;
  }
  if (types.includes('restaurants')) {
    const r = await pool.query(`SELECT id,name,name_en,name_kk,cuisine,cuisine_en,cuisine_kk,area,area_en,area_kk FROM restaurants WHERE is_hidden=FALSE AND (name ILIKE $1 OR COALESCE(name_en,'') ILIKE $1 OR COALESCE(name_kk,'') ILIKE $1 OR cuisine ILIKE $1 OR COALESCE(cuisine_en,'') ILIKE $1 OR COALESCE(cuisine_kk,'') ILIKE $1 OR area ILIKE $1 OR COALESCE(area_en,'') ILIKE $1 OR COALESCE(area_kk,'') ILIKE $1) ORDER BY name LIMIT 20`,[term]);
    output.restaurants = r.rows;
  }
  if (types.includes('orders') && (isAdmin || customerId)) {
    const sql = isAdmin ? `SELECT id FROM orders WHERE id ILIKE $1 OR customer_name ILIKE $1 OR customer_phone ILIKE $1 ORDER BY created_at DESC LIMIT 20` : `SELECT id FROM orders WHERE customer_id=$2 AND (id ILIKE $1 OR customer_name ILIKE $1 OR customer_phone ILIKE $1) ORDER BY created_at DESC LIMIT 20`;
    const r = await pool.query(sql,isAdmin?[term]:[term,customerId]);
    output.orders = await Promise.all(r.rows.map(x=>loadOrder(x.id)));
  }
  return output;
}
module.exports.findCredential=findCredential;
module.exports.listAdmin=listAdmin;
module.exports.audit=audit;
module.exports.saveRestaurant=saveRestaurant;
module.exports.saveDish=saveDish;
module.exports.deleteCatalog=deleteCatalog;
module.exports.createStaff=createStaff;
module.exports.createCourier=createCourier;
module.exports.resetCredential=resetCredential;
module.exports.searchAll=searchAll;

async function updateStaffRestaurant(id, restaurantId, adminId) { await pool.query('UPDATE restaurant_staff SET restaurant_id=$2 WHERE id=$1',[id,restaurantId]); await audit(adminId,'reassign','restaurant_staff',id); }
module.exports.updateStaffRestaurant=updateStaffRestaurant;
async function changeStaffRole(id, role, adminId) {
  if (role !== 'courier') throw new Error('Only conversion to courier is supported');
  await withTransaction(async client => {
    const staff = await client.query('SELECT id,name,email,salt,password_hash FROM restaurant_staff WHERE id=$1 FOR UPDATE',[id]);
    if (!staff.rowCount) throw Object.assign(new Error('Сотрудник не найден.'),{code:'NOT_FOUND'});
    const s=staff.rows[0];
    await client.query('INSERT INTO couriers(id,name,email,salt,password_hash,is_active) VALUES($1,$2,$3,$4,$5,TRUE)',[s.id,s.name,s.email,s.salt,s.password_hash]);
    await client.query('DELETE FROM restaurant_staff WHERE id=$1',[id]);
  });
  await audit(adminId,'change-role-to-courier','staff',id);
}
module.exports.changeStaffRole=changeStaffRole;
