import React, { useEffect, useRef, useState } from "react";
import { X, Paperclip, Plus, Loader2 } from "lucide-react";
import { supabase } from "./supabaseClient.js";

/* Token warna disamakan dengan T di App.jsx (diduplikasi supaya file
   ini berdiri sendiri, sama seperti Inventory.jsx / Servis.jsx). */
const T = {
  paper: "#F6F1E4",
  paperDark: "#EEE6D2",
  ink: "#23281F",
  inkSoft: "#5B5A4C",
  line: "#D8CDAE",
  keluar: "#9C3B34",
  brass: "#A9812F",
  brassDark: "#7C5E20",
  white: "#FFFDF8",
};

export const NOTA_BUCKET = "nota";
export const MAX_FOTO_PER_NOTA = 6;

/* ---------------------------------------------------------
   Kompres foto sebelum diunggah (hemat kuota Supabase gratis).
   Maks sisi terpanjang 1600px, JPEG kualitas 0.72 (+-150-300 KB).
--------------------------------------------------------- */
export async function compressImage(file, maxDim = 1600, quality = 0.72) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Gagal membuka gambar"));
      i.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("Gagal memproses gambar");
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ---------------------------------------------------------
   Nomor nota dari sistem — ditulis tangan di nota fisik.
   Project : N-001, N-002, ... (urut per project)
   Bulanan : NB-MMYY-001, ... (urut per bulan)
   Pakai angka TERBESAR yang ada + 1 (bukan jumlah), jadi aman
   walau ada catatan yang dihapus.
--------------------------------------------------------- */
export function nextNotaNumber(entries, { mode, projectId, bulan }) {
  if (mode === "project") {
    let max = 0;
    entries.forEach((e) => {
      if (e.scope === "project" && e.projectId === projectId) {
        const m = /^N-(\d+)$/.exec(e.noNota || "");
        if (m) max = Math.max(max, parseInt(m[1], 10));
      }
    });
    return `N-${String(max + 1).padStart(3, "0")}`;
  }
  const [y, mo] = String(bulan || "").split("-");
  const prefix = `NB-${mo || "00"}${(y || "00").slice(-2)}-`;
  let max = 0;
  entries.forEach((e) => {
    if (e.scope === "bulanan" && e.bulan === bulan && (e.noNota || "").startsWith(prefix)) {
      const n = parseInt(e.noNota.slice(prefix.length), 10);
      if (!isNaN(n)) max = Math.max(max, n);
    }
  });
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

/* ---------------------------------------------------------
   Storage helpers
--------------------------------------------------------- */
export async function removeNotaPhotos(paths) {
  if (!paths || !paths.length) return;
  try {
    await supabase.storage.from(NOTA_BUCKET).remove(paths);
  } catch (e) {
    console.error("Gagal menghapus foto nota:", e);
  }
}

export async function uploadNotaPhotos(blobs, folder, entryId) {
  const paths = [];
  try {
    for (const blob of blobs) {
      const path = `${folder}/${entryId}-${Math.random().toString(36).slice(2, 8)}.jpg`;
      const { error } = await supabase.storage
        .from(NOTA_BUCKET)
        .upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      paths.push(path);
    }
    return paths;
  } catch (err) {
    if (paths.length) await removeNotaPhotos(paths); // bersihkan yang terlanjur naik
    throw err;
  }
}

// Untuk laporan: ambil foto jadi data-URL supaya file HTML laporan
// berdiri sendiri (tidak bergantung link yang bisa kedaluwarsa).
export async function getNotaDataUrls(paths) {
  const out = {};
  await Promise.all(
    paths.map(async (p) => {
      try {
        const { data, error } = await supabase.storage.from(NOTA_BUCKET).download(p);
        if (error || !data) throw error || new Error("kosong");
        out[p] = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(data);
        });
      } catch (e) {
        console.error("Gagal mengunduh foto nota:", p, e);
      }
    })
  );
  return out;
}

function useSignedUrls(paths) {
  const key = (paths || []).join("|");
  const [urls, setUrls] = useState({});
  useEffect(() => {
    let cancelled = false;
    const list = (paths || []).filter(Boolean);
    if (!list.length) { setUrls({}); return undefined; }
    supabase.storage
      .from(NOTA_BUCKET)
      .createSignedUrls(list, 3600)
      .then(({ data, error }) => {
        if (cancelled || error || !data) return;
        const m = {};
        data.forEach((d) => { if (d.signedUrl && d.path) m[d.path] = d.signedUrl; });
        setUrls(m);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return urls;
}

/* ---------------------------------------------------------
   Picker foto di form catatan
   kept  : path foto yang sudah tersimpan (saat edit)
   added : foto baru [{ id, url }] — blob dipegang oleh induk
--------------------------------------------------------- */
export function NotaPicker({ kept, added, busy, onAddFiles, onRemoveKept, onRemoveAdded }) {
  const inputRef = useRef(null);
  const signed = useSignedUrls(kept);
  const total = kept.length + added.length;

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium" style={{ color: T.inkSoft }}>
          Foto nota ({total}/{MAX_FOTO_PER_NOTA})
        </span>
        <button
          type="button"
          disabled={busy || total >= MAX_FOTO_PER_NOTA}
          onClick={() => inputRef.current?.click()}
          className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-md font-medium disabled:opacity-40"
          style={{ border: `1px solid ${T.line}`, background: T.white, color: T.ink }}
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
          {busy ? "Memproses..." : "Tambah foto"}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            if (files.length) onAddFiles(files);
            e.target.value = "";
          }}
        />
      </div>

      {total === 0 ? (
        <div className="text-xs" style={{ color: T.inkSoft }}>
          Belum ada foto. Foto nota supaya aman kalau tulisan di kertas memudar atau nota hilang.
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {kept.map((p) => (
            <Thumb key={p} src={signed[p]} onRemove={() => onRemoveKept(p)} />
          ))}
          {added.map((a) => (
            <Thumb key={a.id} src={a.url} onRemove={() => onRemoveAdded(a.id)} isNew />
          ))}
        </div>
      )}
    </div>
  );
}

function Thumb({ src, onRemove, isNew }) {
  return (
    <div className="relative rounded-md overflow-hidden" style={{ width: 64, height: 64, border: `1px solid ${T.line}`, background: T.paperDark }}>
      {src ? (
        <img src={src} alt="nota" className="w-full h-full object-cover" />
      ) : (
        <div className="w-full h-full flex items-center justify-center"><Loader2 size={14} className="animate-spin" /></div>
      )}
      {isNew && (
        <span className="absolute left-0 bottom-0 text-[9px] px-1 font-semibold" style={{ background: T.brass, color: T.white }}>baru</span>
      )}
      <button
        type="button"
        onClick={onRemove}
        className="absolute top-0 right-0 p-0.5"
        style={{ background: "rgba(35,40,31,0.7)", color: "#fff" }}
        aria-label="Hapus foto"
      >
        <X size={12} />
      </button>
    </div>
  );
}

/* ---------------------------------------------------------
   Viewer foto nota (dibuka dari tabel catatan)
--------------------------------------------------------- */
export function NotaViewer({ title, paths, onClose }) {
  const signed = useSignedUrls(paths);
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-6 overflow-y-auto"
      style={{ background: "rgba(35,40,31,0.65)" }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-lg p-4 my-4"
        style={{ background: T.white, border: `1px solid ${T.line}` }}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 className="bk-display text-base font-semibold flex items-center gap-1.5" style={{ color: T.ink }}>
            <Paperclip size={15} /> {title}
          </h3>
          <button onClick={onClose} className="p-1 rounded hover:bg-black/5"><X size={18} /></button>
        </div>
        <div className="space-y-3">
          {paths.map((p) => (
            <div key={p} className="rounded-md overflow-hidden" style={{ border: `1px solid ${T.line}`, background: T.paperDark }}>
              {signed[p] ? (
                <a href={signed[p]} target="_blank" rel="noreferrer">
                  <img src={signed[p]} alt="foto nota" className="w-full" />
                </a>
              ) : (
                <div className="py-10 flex justify-center"><Loader2 size={18} className="animate-spin" /></div>
              )}
            </div>
          ))}
        </div>
        <p className="text-xs mt-3" style={{ color: T.inkSoft }}>Ketuk foto untuk membukanya di tab baru (bisa di-zoom).</p>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------
   Lampiran nota di laporan cetak: beberapa foto per lembar A4.
--------------------------------------------------------- */
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dateLabel = (iso) => {
  if (!iso) return "";
  const d = new Date(String(iso).slice(0, 10) + "T00:00:00");
  return isNaN(d) ? iso : d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
};
const rp = (n) => "Rp " + Math.round(Number(n) || 0).toLocaleString("id-ID");

export const NOTA_REPORT_CSS = `
  .nota-page{max-width:800px;margin:24px auto;background:#FFFDF8;border:1px solid #D8CDAE;
    box-shadow:0 2px 18px rgba(35,40,31,.12);padding:26px 28px;height:1040px;
    display:flex;flex-direction:column;}
  .nota-head{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#7C5E20;font-weight:600;
    margin-bottom:10px;padding-bottom:6px;border-bottom:1px solid #D8CDAE;display:flex;justify-content:space-between;}
  .nota-grid{flex:1;min-height:0;display:grid;gap:10px;}
  .nota-grid.g2{grid-template-columns:1fr;grid-template-rows:1fr 1fr;}
  .nota-grid.g4{grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;}
  .nota-grid.g6{grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr 1fr;}
  .nota-cell{border:1px solid #D8CDAE;border-radius:4px;padding:6px;display:flex;flex-direction:column;
    min-height:0;min-width:0;overflow:hidden;background:#fff;}
  .nota-cap{font-size:9.5px;line-height:1.35;margin-bottom:5px;color:#23281F;overflow-wrap:anywhere;}
  .nota-cap b{font-family:'IBM Plex Mono',monospace;color:#7C5E20;}
  .nota-img{flex:1;min-height:0;position:relative;}
  .nota-img img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;}
  .nota-missing{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
    font-size:10px;color:#a39d84;font-style:italic;text-align:center;padding:8px;}
  .notano{font-family:'IBM Plex Mono',monospace;font-size:9.5px;color:#7C5E20;margin-top:2px;}
  @media print{
    .nota-page{max-width:100%;margin:0;border:none;box-shadow:none;padding:0;height:262mm;
      page-break-before:always;break-before:page;}
  }
`;

// rows: baris laporan (punya noNota, fotoNota, tanggal, keterangan, keluar)
// notaMap: { path: dataUrl }, perPage: 2 | 4 | 6
export function buildNotaAppendixHTML({ rows, notaMap, perPage, title }) {
  const cells = [];
  rows.forEach((r) => {
    const list = r.fotoNota || [];
    list.forEach((p, idx) => {
      cells.push({
        src: notaMap[p] || "",
        cap:
          `<b>${esc(r.noNota || "—")}</b> · ${esc(dateLabel(r.tanggal))} · ${esc(r.keterangan)}` +
          (r.keluar ? ` · ${esc(rp(r.keluar))}` : "") +
          (list.length > 1 ? ` · foto ${idx + 1}/${list.length}` : ""),
      });
    });
  });
  if (!cells.length) return "";

  const size = [2, 4, 6].includes(perPage) ? perPage : 4;
  const totalPages = Math.ceil(cells.length / size);
  let html = "";
  for (let pg = 0; pg < totalPages; pg++) {
    const slice = cells.slice(pg * size, pg * size + size);
    html += `<div class="nota-page">
      <div class="nota-head"><span>Lampiran Nota — ${esc(title)}</span><span>Halaman ${pg + 1} dari ${totalPages}</span></div>
      <div class="nota-grid g${size}">
        ${slice
          .map(
            (c) => `<div class="nota-cell">
          <div class="nota-cap">${c.cap}</div>
          <div class="nota-img">${
            c.src ? `<img src="${c.src}" alt="nota">` : `<div class="nota-missing">(foto tidak dapat dimuat)</div>`
          }</div>
        </div>`
          )
          .join("")}
      </div>
    </div>`;
  }
  return html;
}
