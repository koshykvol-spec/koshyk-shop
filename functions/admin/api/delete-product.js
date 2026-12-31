// POST /admin/api/delete-product — { id }
// Видаляє товар разом з описом, відгуками та фото (D1 + R2).
// Товар, який є хоч в одному замовленні, не видаляється (історія замовлень).
import { invalidateCatalogStats } from "../../_lib/catalog-stats.js";

export async function onRequestPost(context) {
  const { env, request } = context;

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Некоректний запит" }, 400);
  }

  const id = parseInt(body.id, 10);
  if (!id) return json({ ok: false, error: "Відсутній id товару" }, 400);

  const db = env.koshyk_db;
  const product = await db.prepare("SELECT id FROM products WHERE id = ?").bind(id).first();
  if (!product) return json({ ok: false, error: "Товар не знайдено" }, 404);

  const ordered = await db.prepare("SELECT 1 FROM order_items WHERE product_id = ? LIMIT 1").bind(id).first();
  if (ordered) {
    return json({ ok: false, error: "Товар є в замовленнях, тому видалити не можна. Зніміть позначку «В наявності»." }, 409);
  }

  const { results: images } = await db.prepare("SELECT r2_key FROM product_images WHERE product_id = ?").bind(id).all();

  // batch — одна транзакція: або видаляється все, або нічого
  await db.batch(
    ["product_images", "product_content", "product_reviews"]
      .map((t) => db.prepare(`DELETE FROM ${t} WHERE product_id = ?`).bind(id))
      .concat(db.prepare("DELETE FROM products WHERE id = ?").bind(id))
  );

  // Файли — після бази: якщо R2 збоїть, лишиться лише зайвий файл, а не товар без фото
  try {
    await Promise.all(images.map((i) => env.koshyk_img.delete(i.r2_key)));
  } catch (e) {}

  await invalidateCatalogStats(db);
  return json({ ok: true });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
