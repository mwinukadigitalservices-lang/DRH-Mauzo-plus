import { neon } from '@neondatabase/serverless';

export default async function handler(req, res) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    return res.status(500).json({ error: 'DATABASE_URL haijawekwa kwenye Environment Variables' });
  }

  const sql = neon(connectionString);

  try {
    if (req.method === 'GET') {
      const productsRows = await sql`
        SELECT
          id,
          name,
          qty::float AS qty,
          unit,
          buy_price::float AS "buyPrice",
          sell_price::float AS "sellPrice",
          to_char(expire_date, 'YYYY-MM-DD') AS "expireDate"
        FROM products
        ORDER BY created_at DESC NULLS LAST, name ASC
      `;

      const salesRows = await sql`
        SELECT
          id,
          to_char(date_str, 'YYYY-MM-DD') AS "dateStr",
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
        FROM sales
        ORDER BY created_at DESC NULLS LAST, id DESC
      `;

      return res.status(200).json({ products: productsRows, sales: salesRows });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method hairuhusiwi' });
    }

    const { action, data } = req.body || {};

    if (action === 'ADD_PRODUCT') {
      await sql`
        INSERT INTO products (id, name, qty, unit, buy_price, sell_price, expire_date)
        VALUES (${data.id}, ${data.name}, ${data.qty}, ${data.unit}, ${data.buyPrice}, ${data.sellPrice}, ${data.expireDate})
      `;
      return res.status(200).json({ ok: true });
    }

    if (action === 'UPDATE_PRODUCT') {
      await sql`
        UPDATE products
        SET qty = ${data.qty}, expire_date = ${data.expireDate}
        WHERE id = ${data.id}
      `;
      return res.status(200).json({ ok: true });
    }

    if (action === 'DELETE_PRODUCT') {
      await sql`DELETE FROM products WHERE id = ${data.id}`;
      return res.status(200).json({ ok: true });
    }

    if (action === 'ADD_SALE') {
      await sql`
        UPDATE products
        SET qty = GREATEST(0, qty - ${data.qty})
        WHERE id = ${data.productId}
      `;
      await sql`
        INSERT INTO sales (
          id, date_str, time_str, product_id, product_name,
          qty, unit, payment_method, buy_price, sell_price,
          total_revenue, profit
        )
        VALUES (
          ${data.id}, ${data.dateStr}, ${data.timeStr}, ${data.productId}, ${data.productName},
          ${data.qty}, ${data.unit}, ${data.paymentMethod}, ${data.buyPrice}, ${data.sellPrice},
          ${data.totalRevenue}, ${data.profit}
        )
      `;
      return res.status(200).json({ ok: true });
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
