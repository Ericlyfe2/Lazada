import { useState } from "react";
import { inputCls } from "../cells";
import { Btn, Note, errMsg, useAction, useUpload, when } from "./common";

export interface FeedUploadInfo { filename: string; format: string; sizeBytes: number; products: number; createdAt: string }

const MAX_BYTES = 4 * 1024 * 1024;
const kb = (n: number): string => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const guess = (name: string): string => { const e = name.split(".").pop()?.toLowerCase() ?? ""; return ["csv", "json", "xml"].includes(e) ? e : ""; };

/** For feed suppliers: upload a CSV, JSON or XML file instead of (or as well as) giving a feed address. */
export function SupplierFeedFile({ supplierId, current, hasUrl, mayManage }: { supplierId: string; current: FeedUploadInfo | null; hasUrl: boolean; mayManage: boolean }) {
  const up = useUpload();
  const remove = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [format, setFormat] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const tooBig = !!file && file.size > MAX_BYTES;

  async function send() {
    if (!file || !format || tooBig) return;
    setNote(null);
    try {
      const r = await up.mutateAsync({ path: `/suppliers/${supplierId}/feed-file?format=${format}&filename=${encodeURIComponent(file.name)}`, file });
      setNote({ ok: true, text: `${r.filename} uploaded: ${r.products} product${r.products === 1 ? "" : "s"} found. The next catalogue sync reads it.` });
      setFile(null);
    } catch (e) {
      setNote({ ok: false, text: errMsg(e) });
    }
  }

  return (
    <div className="space-y-2">
      <h3 className="t-body font-semibold">Feed file</h3>
      <p className="t-meta text-ink-600">
        {current
          ? `Products are read from the uploaded file ${current.filename} (${current.products} products, ${current.format.toUpperCase()}, ${kb(current.sizeBytes)}, uploaded ${when(current.createdAt)}). It is used instead of the feed address until you remove it.`
          : hasUrl ? "Products are read from the feed address. You can upload a file instead." : "No feed address is set. Upload a CSV, JSON or XML file to give this supplier a catalogue."}
      </p>
      {mayManage ? (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-0.5">
              <label htmlFor={`ff-${supplierId}`} className="t-meta block font-semibold">Feed file (CSV, JSON or XML, up to 4 MB)</label>
              <input id={`ff-${supplierId}`} type="file" accept=".csv,.json,.xml,text/csv,application/json,application/xml,text/xml" className={`${inputCls} w-72 max-w-full`}
                onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setFormat(f ? guess(f.name) : ""); setNote(null); }} />
            </div>
            {file && !guess(file.name) ? (
              <div className="space-y-0.5">
                <label htmlFor={`fmt-${supplierId}`} className="t-meta block font-semibold">File type</label>
                <select id={`fmt-${supplierId}`} value={format} onChange={(e) => setFormat(e.target.value)} className={inputCls}><option value="">Choose…</option><option value="csv">CSV</option><option value="json">JSON</option><option value="xml">XML</option></select>
              </div>
            ) : null}
            <Btn disabled={!file || !format || tooBig || up.isPending} onClick={() => void send()}>{up.isPending ? "Uploading…" : "Upload file"}</Btn>
            {current ? <Btn kind="danger" disabled={remove.busy} onClick={() => void remove.run("DELETE", `/suppliers/${supplierId}/feed-file`, undefined, "Uploaded file removed.")}>Remove uploaded file</Btn> : null}
          </div>
          {tooBig ? <p role="alert" className="t-meta text-mall">That file is {kb(file!.size)}. The limit is 4 MB. Host it at a feed address instead, or split it into several files.</p> : null}
          <Note note={note} /><Note note={remove.note} />
        </>
      ) : null}
    </div>
  );
}
