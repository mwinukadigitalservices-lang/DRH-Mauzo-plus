import { neon } from '@neondatabase/serverless';

function isLowStockItem(qty, unit) {
  const numQty = Number(qty || 0);
  const u = String(unit || '').toLowerCase().trim();
  const isBag = u === 'bags' || u === 'bag' || u === 'mifuko' || u === 'mfuko';
  const threshold = isBag ? 100 : 5;
  return {
    isLow: numQty < threshold,
    threshold
  };
}

export default async function handler(req, res) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    return res.status(500).json({ error: 'DATABASE_URL haijawekwa kwenye Environment Variables' });
  }

  const sql = neon(connectionString);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        store_id TEXT NOT NULL DEFAULT 'STORE-01',
        store_name TEXT NOT NULL DEFAULT 'DRH Main Store',
        role TEXT NOT NULL DEFAULT 'staff',
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;

    await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS store_id TEXT NOT NULL DEFAULT 'STORE-01'`;
    await sql`ALTER TABLE sales ADD COLUMN IF NOT EXISTS store_id TEXT NOT NULL DEFAULT 'STORE-01'`;

    await sql`
      INSERT INTO users (id, username, store_id, store_name, role, active)
      VALUES ('usr-owner-1', 'Andrew J Mwinuka', 'STORE-01', 'DRH Main Store', 'owner', TRUE)
      ON CONFLICT (username) DO NOTHING
    `;

    if (req.method === 'GET') {
      const productsRows = await sql`
        SELECT
          id,
          name,
          qty::float AS qty,
          unit,
          buy_price::float AS "buyPrice",
          sell_price::float AS "sellPrice",
          to_char(expire_date::date, 'YYYY-MM-DD') AS "expireDate",
          COALESCE(store_id, 'STORE-01') AS "storeId"
        FROM products
        ORDER BY created_at DESC NULLS LAST, name ASC
      `;

      const salesRows = await sql`
        SELECT
          id,
          to_char(date_str::date, 'YYYY-MM-DD') AS "dateStr",
          time_str AS "timeStr",
          product_id AS "productId",
          product_name AS "productName",
          COALESCE(store_id, 'STORE-01') AS "storeId",
          qty::float AS qty,
          unit,
          payment_method AS "paymentMethod",
          buy_price::float AS "buyPrice",
          sell_price::float AS "sellPrice",
          total_revenue::float AS "totalRevenue",
          profit::float AS profit
        FROM sales
        ORDER BY created_at DESC NULLS LAST, id DESC
      `;

      const usersRows = await sql`
        SELECT
          id,
          username,
          COALESCE(store_id, 'STORE-01') AS "storeId",
          COALESCE(store_name, store_id, 'DRH Main Store') AS "storeName",
          COALESCE(role, 'staff') AS role,
          COALESCE(active, TRUE) AS active
        FROM users
        WHERE COALESCE(active, TRUE) = TRUE
        ORDER BY created_at DESC NULLS LAST, username ASC
      `;

      const lowStockAlerts = productsRows
        .map(p => {
          const check = isLowStockItem(p.qty, p.unit);
          if (!check.isLow) return null;
          return {
            productId: p.id,
            productName: p.name,
            storeId: p.storeId,
            qty: p.qty,
            unit: p.unit,
            threshold: check.threshold,
            alertMessage: `Low stock (${p.qty} ${p.unit} < ${check.threshold}) - ${p.storeId}`
          };
        })
        .filter(Boolean);

      return res.status(200).json({
        products: productsRows,
        sales: salesRows,
        users: usersRows,
        lowStockAlerts
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method hairuhusiwi' });
    }

    const { action, data } = req.body || {};

    if (action === 'VERIFY_USER') {
      const uname = String(data?.username || '').trim().toLowerCase();
      if (!uname) {
        return res.status(400).json({ error: 'Jina la mtumiaji linahitajika' });
      }
      const rows = await sql`
        SELECT
          id,
          username,
          COALESCE(store_id, 'STORE-01') AS "storeId",
          COALESCE(store_name, store_id, 'DRH Main Store') AS "storeName",
          COALESCE(role, 'staff') AS role,
          COALESCE(active, TRUE) AS active
        FROM users
        WHERE LOWER(TRIM(username)) = ${uname} AND COALESCE(active, TRUE) = TRUE
        LIMIT 1
      `;
      if (!rows.length) {
        return res.status(401).json({ error: 'Jina hili halijasajiliwa au limefutwa na mmiliki wa mfumo.' });
      }
      return res.status(200).json({ ok: true, user: rows[0] });
    }

    if (action === 'ADD_USER') {
      const username = String(data?.username || '').trim();
      const storeId = String(data?.storeId || 'STORE-01').trim().toUpperCase();
      const storeName = String(data?.storeName || storeId).trim();
      const role = String(data?.role || 'staff').trim();
      const id = String(data?.id || ('usr-' + Date.now())).trim();

      if (!username || !storeId) {
        return res.status(400).json({ error: 'Jina la user na Store ID vinahitajika' });
      }

      await sql`
        INSERT INTO users (id, username, store_id, store_name, role, active)
        VALUES (${id}, ${username}, ${storeId}, ${storeName}, ${role}, TRUE)
        ON CONFLICT (username) DO UPDATE SET
          store_id = EXCLUDED.store_id,
          store_name = EXCLUDED.store_name,
          role = EXCLUDED.role,
          active = TRUE
      `;
      return res.status(200).json({ ok: true });
    }

    if (action === 'DELETE_USER') {
      if (!data?.id) {
        return res.status(400).json({ error: 'ID ya user inahitajika' });
      }
      await sql`DELETE FROM users WHERE id = ${data.id}`;
      return res.status(200).json({ ok: true });
    }

    if (action === 'ADD_PRODUCT') {
      const storeId = String(data.storeId || data.store_id || 'STORE-01').trim().toUpperCase();
      await sql`
        INSERT INTO products (id, name, qty, unit, buy_price, sell_price, expire_date, store_id)
        VALUES (
          ${data.id},
          ${data.name},
          ${data.qty},
          ${data.unit},
          ${data.buyPrice},
          ${data.sellPrice},
          ${data.expireDate},
          ${storeId}
        )
      `;
      const check = isLowStockItem(data.qty, data.unit);
      return res.status(200).json({ ok: true, lowStock: check.isLow, threshold: check.threshold });
    }

    if (action === 'UPDATE_PRODUCT') {
      await sql`
        UPDATE products
        SET qty = ${data.qty}, expire_date = ${data.expireDate}
        WHERE id = ${data.id}
      `;
      const updatedRows = await sql`SELECT qty::float AS qty, unit FROM products WHERE id = ${data.id} LIMIT 1`;
      const item = updatedRows[0] || { qty: data.qty, unit: '' };
      const check = isLowStockItem(item.qty, item.unit);
      return res.status(200).json({ ok: true, lowStock: check.isLow, threshold: check.threshold });
    }

    if (action === 'DELETE_PRODUCT') {
      await sql`DELETE FROM products WHERE id = ${data.id}`;
      return res.status(200).json({ ok: true });
    }

    if (action === 'ADD_SALE') {
      const storeId = String(data.storeId || data.store_id || 'STORE-01').trim().toUpperCase();
      await sql`
        UPDATE products
        SET qty = GREATEST(0, qty - ${data.qty})
        WHERE id = ${data.productId}
      `;
      await sql`
        INSERT INTO sales (
          id, date_str, time_str, product_id, product_name, store_id,
          qty, unit, payment_method, buy_price, sell_price,
          total_revenue, profit
        )
        VALUES (
          ${data.id}, ${data.dateStr}, ${data.timeStr}, ${data.productId}, ${data.productName}, ${storeId},
          ${data.qty}, ${data.unit}, ${data.paymentMethod}, ${data.buyPrice}, ${data.sellPrice},
          ${data.totalRevenue}, ${data.profit}
        )
      `;

      let lowStock = false;
      let threshold = 5;
      if (data.productId) {
        const prodRows = await sql`SELECT qty::float AS qty, unit FROM products WHERE id = ${data.productId} LIMIT 1`;
        if (prodRows.length) {
          const check = isLowStockItem(prodRows[0].qty, prodRows[0].unit);
          lowStock = check.isLow;
          threshold = check.threshold;
        }
      }

      return res.status(200).json({ ok: true, lowStock, threshold });
    }

    if (action === 'DELETE_SALE') {
      await sql`DELETE FROM sales WHERE id = ${data.id}`;
      return res.status(200).json({ ok: true });
    }

    if (action === 'DELETE_SALES_BATCH') {
      const ids = Array.isArray(data?.ids) ? data.ids : [];
      if (ids.length > 0) {
        await sql`DELETE FROM sales WHERE id = ANY(${ids})`;
      }
      return res.status(200).json({ ok: true });
    }

    if (action === 'DELETE_ALL_SALES') {
      await sql`DELETE FROM sales`;
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Action haijatambulika' });
  } catch (err) {
    console.error('Neon DB Error:', err);
    return res.status(500).json({ error: err.message || 'Hitilafu ya database' });
  }
}
