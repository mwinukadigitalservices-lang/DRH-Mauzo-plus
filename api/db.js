import { neon } from '@neondatabase/serverless';

function sanitizeStoreId(rawStoreId) {
  const clean = String(rawStoreId || 'STORE-01').trim().toUpperCase();
  return clean || 'STORE-01';
}

function storeSlug(rawStoreId) {
  const slug = sanitizeStoreId(rawStoreId)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'store_01';
}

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

async function ensureStoreSchema(sql, storeId) {
  const cleanId = sanitizeStoreId(storeId);
  const slug = storeSlug(cleanId);
  const stockTbl = `stock_${slug}`;
  const salesTbl = `sales_${slug}`;

  await sql`
    CREATE TABLE IF NOT EXISTS store_registry (
      store_id TEXT PRIMARY KEY,
      store_name TEXT NOT NULL,
      owner_name TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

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

  await sql`
    INSERT INTO store_registry (store_id, store_name, owner_name)
    VALUES (${cleanId}, ${cleanId}, 'Owner')
    ON CONFLICT (store_id) DO NOTHING
  `;

  await sql.query(`
    CREATE TABLE IF NOT EXISTS "${stockTbl}" (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      name TEXT NOT NULL,
      qty NUMERIC NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'bags',
      buy_price NUMERIC NOT NULL DEFAULT 0,
      sell_price NUMERIC NOT NULL DEFAULT 0,
      expire_date DATE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  await sql.query(`
    CREATE TABLE IF NOT EXISTS "${salesTbl}" (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      date_str DATE NOT NULL,
      time_str TEXT NOT NULL,
      product_id TEXT,
      product_name TEXT NOT NULL,
      qty NUMERIC NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'bags',
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      buy_price NUMERIC NOT NULL DEFAULT 0,
      sell_price NUMERIC NOT NULL DEFAULT 0,
      total_revenue NUMERIC NOT NULL DEFAULT 0,
      profit NUMERIC NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  return { cleanId, stockTbl, salesTbl };
}

export default async function handler(req, res) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    return res.status(500).json({ error: 'DATABASE_URL haijawekwa kwenye Environment Variables' });
  }

  const sql = neon(connectionString);

  try {
    if (req.method === 'GET') {
      const reqStoreId = sanitizeStoreId(req.query?.storeId || 'STORE-01');
      const reqUser = String(req.query?.username || '').trim();
      const { cleanId, stockTbl, salesTbl } = await ensureStoreSchema(sql, reqStoreId);

      const userRows = reqUser
        ? await sql`
            SELECT
              id,
              username,
              COALESCE(store_id, 'STORE-01') AS "storeId",
              COALESCE(store_name, store_id, 'DRH Main Store') AS "storeName",
              LOWER(COALESCE(role, 'staff')) AS role,
              COALESCE(active, TRUE) AS active
            FROM users
            WHERE LOWER(TRIM(username)) = LOWER(${reqUser}) AND COALESCE(active, TRUE) = TRUE
            LIMIT 1
          `
        : [];

      const activeUser = userRows[0] || null;
      const isOwner = activeUser?.role === 'owner';
      const targetStoreId = (!isOwner && activeUser?.storeId)
        ? sanitizeStoreId(activeUser.storeId)
        : cleanId;

      const targetTables = targetStoreId === cleanId
        ? { cleanId: targetStoreId, stockTbl, salesTbl }
        : await ensureStoreSchema(sql, targetStoreId);

      const productsRows = await sql.query(`
        SELECT
          id,
          COALESCE(store_id, '${targetTables.cleanId}') AS "storeId",
          name,
          qty::float AS qty,
          unit,
          buy_price::float AS "buyPrice",
          sell_price::float AS "sellPrice",
          to_char(expire_date::date, 'YYYY-MM-DD') AS "expireDate"
        FROM "${targetTables.stockTbl}"
        ORDER BY created_at DESC NULLS LAST, name ASC
      `);

      const salesRows = await sql.query(`
        SELECT
          id,
          COALESCE(store_id, '${targetTables.cleanId}') AS "storeId",
          to_char(date_str::date, 'YYYY-MM-DD') AS "dateStr",
          time_str AS "timeStr",
          product_id AS "productId",
          product_name AS "productName",
          qty::float AS qty,
          unit,
          payment_method AS "paymentMethod",
          buy_price::float AS "buyPrice",
          sell_price::float AS "sellPrice",
          total_revenue::float AS "totalRevenue",
          profit::float AS profit
        FROM "${targetTables.salesTbl}"
        ORDER BY created_at DESC NULLS LAST, id DESC
      `);

      const usersRows = isOwner
        ? await sql`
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
          `
        : (activeUser ? [activeUser] : []);

      let storeSummaries = [];
      if (isOwner) {
        const stores = await sql`
          SELECT
            store_id AS "storeId",
            store_name AS "storeName",
            owner_name AS "ownerName"
          FROM store_registry
          ORDER BY store_id ASC
        `;

        for (const st of stores) {
          const stId = sanitizeStoreId(st.storeId);
          const stTables = await ensureStoreSchema(sql, stId);
          const agg = await sql.query(`
            SELECT
              COUNT(*)::int AS "productCount",
              COALESCE(SUM(qty), 0)::float AS "totalStockQty",
              COALESCE(SUM(qty * buy_price), 0)::float AS "stockCostValue",
              COALESCE(SUM(qty * sell_price), 0)::float AS "stockRetailValue"
            FROM "${stTables.stockTbl}"
          `);
          const stats = agg[0] || {
            productCount: 0,
            totalStockQty: 0,
            stockCostValue: 0,
            stockRetailValue: 0
          };
          storeSummaries.push({
            storeId: stId,
            storeName: st.storeName,
            ownerName: st.ownerName,
            ...stats
          });
        }
      }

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
        activeStoreId: targetTables.cleanId,
        isOwner,
        products: productsRows,
        sales: salesRows,
        users: usersRows,
        storeSummaries,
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
          LOWER(COALESCE(role, 'staff')) AS role,
          COALESCE(active, TRUE) AS active
        FROM users
        WHERE LOWER(TRIM(username)) = ${uname} AND COALESCE(active, TRUE) = TRUE
        LIMIT 1
      `;
      if (!rows.length) {
        return res.status(401).json({ error: 'Jina hili halijasajiliwa au limefutwa na mmiliki wa mfumo.' });
      }
      await ensureStoreSchema(sql, rows[0].storeId);
      return res.status(200).json({ ok: true, user: rows[0] });
    }

    if (action === 'ADD_USER') {
      const username = String(data?.username || '').trim();
      const storeId = sanitizeStoreId(data?.storeId || 'STORE-01');
      const storeName = String(data?.storeName || storeId).trim();
      const ownerName = String(data?.ownerName || username).trim();
      const role = String(data?.role || 'staff').trim().toLowerCase();
      const id = String(data?.id || ('usr-' + Date.now())).trim();

      if (!username || !storeId) {
        return res.status(400).json({ error: 'Jina la user na Store ID vinahitajika' });
      }

      await ensureStoreSchema(sql, storeId);

      await sql`
        INSERT INTO store_registry (store_id, store_name, owner_name)
        VALUES (${storeId}, ${storeName}, ${role === 'owner' ? username : ownerName})
        ON CONFLICT (store_id) DO UPDATE SET
          store_name = EXCLUDED.store_name,
          owner_name = CASE
            WHEN ${role} = 'owner' THEN EXCLUDED.owner_name
            ELSE store_registry.owner_name
          END
      `;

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

    const reqStoreId = sanitizeStoreId(data?.storeId || data?.store_id || 'STORE-01');
    const { cleanId, stockTbl, salesTbl } = await ensureStoreSchema(sql, reqStoreId);

    if (action === 'ADD_PRODUCT') {
      await sql`
        INSERT INTO ${sql.unsafe(`"${stockTbl}"`)} (
          id, store_id, name, qty, unit, buy_price, sell_price, expire_date
        )
        VALUES (
          ${data.id}, ${cleanId}, ${data.name}, ${data.qty}, ${data.unit},
          ${data.buyPrice}, ${data.sellPrice}, ${data.expireDate}
        )
      `;
      const check = isLowStockItem(data.qty, data.unit);
      return res.status(200).json({ ok: true, lowStock: check.isLow, threshold: check.threshold });
    }

    if (action === 'UPDATE_PRODUCT') {
      await sql`
        UPDATE ${sql.unsafe(`"${stockTbl}"`)}
        SET qty = ${data.qty}, expire_date = ${data.expireDate}, updated_at = NOW()
        WHERE id = ${data.id}
      `;
      const updatedRows = await sql`
        SELECT qty::float AS qty, unit FROM ${sql.unsafe(`"${stockTbl}"`)} WHERE id = ${data.id} LIMIT 1
      `;
      const item = updatedRows[0] || { qty: data.qty, unit: '' };
      const check = isLowStockItem(item.qty, item.unit);
      return res.status(200).json({ ok: true, lowStock: check.isLow, threshold: check.threshold });
    }

    if (action === 'DELETE_PRODUCT') {
      await sql`DELETE FROM ${sql.unsafe(`"${stockTbl}"`)} WHERE id = ${data.id}`;
      return res.status(200).json({ ok: true });
    }

    if (action === 'ADD_SALE') {
      await sql`
        UPDATE ${sql.unsafe(`"${stockTbl}"`)}
        SET qty = GREATEST(0, qty - ${data.qty}), updated_at = NOW()
        WHERE id = ${data.productId}
      `;
      await sql`
        INSERT INTO ${sql.unsafe(`"${salesTbl}"`)} (
          id, store_id, date_str, time_str, product_id, product_name,
          qty, unit, payment_method, buy_price, sell_price,
          total_revenue, profit
        )
        VALUES (
          ${data.id}, ${cleanId}, ${data.dateStr}, ${data.timeStr}, ${data.productId},
          ${data.productName}, ${data.qty}, ${data.unit}, ${data.paymentMethod},
          ${data.buyPrice}, ${data.sellPrice}, ${data.totalRevenue}, ${data.profit}
        )
      `;

      let lowStock = false;
      let threshold = 5;
      if (data.productId) {
        const prodRows = await sql`
          SELECT qty::float AS qty, unit FROM ${sql.unsafe(`"${stockTbl}"`)} WHERE id = ${data.productId} LIMIT 1
        `;
        if (prodRows.length) {
          const check = isLowStockItem(prodRows[0].qty, prodRows[0].unit);
          lowStock = check.isLow;
          threshold = check.threshold;
        }
      }

      return res.status(200).json({ ok: true, lowStock, threshold });
    }

    if (action === 'DELETE_SALE') {
      await sql`DELETE FROM ${sql.unsafe(`"${salesTbl}"`)} WHERE id = ${data.id}`;
      return res.status(200).json({ ok: true });
    }

    if (action === 'DELETE_SALES_BATCH') {
      const ids = Array.isArray(data?.ids) ? data.ids : [];
      if (ids.length > 0) {
        await sql`DELETE FROM ${sql.unsafe(`"${salesTbl}"`)} WHERE id = ANY(${ids})`;
      }
      return res.status(200).json({ ok: true });
    }

    if (action === 'DELETE_ALL_SALES') {
      await sql`DELETE FROM ${sql.unsafe(`"${salesTbl}"`)}`;
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Action haijatambulika' });
  } catch (err) {
    console.error('Neon DB Error:', err);
    return res.status(500).json({ error: err.message || 'Hitilafu ya database' });
  }
}
