import { getStore } from "@netlify/blobs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const config = { path: "/api/:aksi", rateLimit: { windowLimit: 40, windowSize: 60, aggregateBy: ["ip", "domain"] } };

const TOPIK = ["Cinta", "Keluarga", "Kerjaan", "Sekolah / kuliah", "Pertemanan", "Diri sendiri", "Random aja"];
const BAHAYA = /bunuh diri|bundir|akhiri hidup|ngakhirin hidup|(pengen|pengin|ingin|mau|mending|pgn|pingin)( \S+)? (mati|mokad)\b|(ga|gak|nggak|ngga|enggak|tidak|tak)( \S+)? (mau|pengen|ingin|pengin|kuat) hidup|(nyakitin|menyakiti|nyakiti|lukai|melukai|ngelukain) diri|self ?harm|suicid|nyilet|sayat|(capek|cape|lelah) hidup/i;
const hash = s => createHash("sha256").update(String(s)).digest();
const kunci = kode => "c/" + hash(String(kode).trim().toUpperCase()).toString("hex").slice(0, 40);
const teks = (v, max) => typeof v === "string" ? v.trim().slice(0, max) : "";
// Sensor otomatis; tetap harus dicek manusia sebelum tampil.
export const sensor = s => s
  .replace(/https?:\/\/\S+|www\.\S+/gi, "[link]")
  .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email]")
  .replace(/@[\w.]{3,}/g, "[akun]")
  .replace(/\+?\d[\d\s().-]{7,}\d/g, "[nomor]");
const jawab = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const gagal = (pesan, status = 400) => jawab({ pesan }, status);

// PEMBALAS = "Nama:sandi, Nama2:sandi2" (sandi minimal 12 karakter)
const akun = env => (env || "").split(",").map(x => { const i = x.indexOf(":"); return { nama: x.slice(0, i).trim(), sandi: x.slice(i + 1).trim() } }).filter(a => a.nama && a.sandi.length >= 12);

async function semua(store) {
  const { blobs } = await store.list({ prefix: "c/" });
  const out = [];
  for (let i = 0; i < blobs.length; i += 20)
    out.push(...await Promise.all(blobs.slice(i, i + 20).map(async b => ({ id: b.key, ...await store.get(b.key, { type: "json" }) }))));
  return out.filter(c => c.teks).sort((a, b) => b.w - a.w);
}
async function susunCerita(store) {
  const c = (await semua(store)).filter(c => c.publik && c.tampil);
  await store.setJSON("cerita", c.slice(0, 100).map(c => ({ pid: c.pid, topik: c.topik, teks: c.tampil, balasan: c.balasan.map(b => ({ nama: b.nama, teks: b.teks })) })));
}

export async function tangani(req, store, env) {
  const aksi = new URL(req.url).pathname.split("/").pop();
  const tim = akun(env);
  if (req.method === "GET") {
    if (aksi === "status") return jawab({ buka: tim.length > 0 });
    if (aksi === "cerita") return jawab(await store.get("cerita", { type: "json" }) || []);
    return gagal("Nggak ketemu.", 404);
  }
  if (req.method !== "POST" || !(req.headers.get("content-type") || "").includes("application/json")) return gagal("Permintaan salah.", 405);
  let b; try { b = JSON.parse((await req.text()).slice(0, 20000)) } catch { return gagal("Permintaan salah.") }
  if (!b || typeof b !== "object") return gagal("Permintaan salah.");

  if (aksi === "kirim") {
    if (!tim.length) return gagal("Teman curhat belum buka.", 503);
    const t = teks(b.teks, 3000);
    if (t.length < 10) return gagal("Ceritain sedikit lagi ya.");
    if (b.setuju !== true) return gagal("Persetujuannya belum dicentang.");
    if (BAHAYA.test(t)) return jawab({ bahaya: true }, 422);
    const kode = randomBytes(10).toString("hex").toUpperCase().match(/.{5}/g).join("-");
    await store.setJSON(kunci(kode), { pid: randomBytes(6).toString("hex"), teks: t, topik: TOPIK.includes(b.topik) ? b.topik : "Random aja", publik: b.publik === true, tampil: "", balasan: [], w: Date.now() });
    return jawab({ kode });
  }
  if (aksi === "lihat" || aksi === "hapus") {
    const k = kunci(teks(b.kode, 60)), c = await store.get(k, { type: "json" });
    if (!c) return gagal("Kodenya nggak ketemu. Cek lagi ya.", 404);
    if (aksi === "lihat") return jawab({ teks: c.teks, topik: c.topik, w: c.w, tampil: !!c.tampil, balasan: c.balasan });
    await store.delete(k);
    if (c.tampil) await susunCerita(store);
    return jawab({ ok: true });
  }

  // Semua di bawah ini khusus tim pembalas
  const h = hash(b.sandi || "");
  let saya = null;
  for (const a of tim) if (timingSafeEqual(h, hash(a.sandi))) saya = a;
  if (!saya) { await new Promise(r => setTimeout(r, 600)); return gagal("Sandi salah.", 401) }
  if (aksi === "tim-daftar") return jawab({ nama: saya.nama, isi: (await semua(store)).map(c => ({ ...c, usul: sensor(c.teks) })) });
  if (!/^c\/[0-9a-f]{40}$/.test(b.id || "")) return gagal("Curhat nggak ketemu.", 404);
  const c = await store.get(b.id, { type: "json" });
  if (!c) return gagal("Curhat nggak ketemu, mungkin udah dihapus pemiliknya.", 404);
  if (aksi === "tim-balas") {
    const t = teks(b.teks, 3000);
    if (t.length < 2) return gagal("Balasannya masih kosong.");
    c.balasan.push({ nama: saya.nama, teks: t, w: Date.now() });
    await store.setJSON(b.id, c);
  } else if (aksi === "tim-tampil") {
    if (!c.publik) return gagal("Pemiliknya nggak ngizinin curhat ini ditampilin.", 403);
    c.tampil = sensor(teks(b.teks, 3000));
    await store.setJSON(b.id, c);
  } else if (aksi === "tim-hapus") await store.delete(b.id);
  else return gagal("Nggak ketemu.", 404);
  if (c.tampil || aksi === "tim-tampil") await susunCerita(store);
  return jawab({ ok: true });
}

export default async req => {
  try { return await tangani(req, getStore({ name: "curhat", consistency: "strong" }), process.env.PEMBALAS) }
  catch (e) { console.error(e?.name || "error"); return gagal("Lagi ada gangguan, coba lagi sebentar ya.", 500) }
};
