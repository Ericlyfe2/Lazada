import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { Link } from "react-router";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { IMAGE_SEARCH_TYPES, type ImageSearchPayload } from "@lazaada/shared";
import { api } from "../../lib/api";
import { photoProblem, shrinkPhoto } from "../../lib/photo";
import { useDocumentTitle } from "../../lib/useDocumentTitle";
import { useCurrency } from "../../providers/CurrencyProvider";
import { Icon } from "../../components/ui/Icon";
import { ProductCard } from "../../components/ui/ProductCard";
import { EmptyState, ErrorCard, Section, SkeletonCard } from "../../components/ui/States";

interface Chosen { id: number; blob: Blob }
/** Private like everything not listed in privateCache: signing in or out drops it, and so does leaving it alone for a few minutes. */
const PHOTO = ["image-search", "photo"];
const GRID = "grid grid-cols-2 gap-x-2 px-2 md:grid-cols-3 lg:grid-cols-5 lg:gap-x-3 lg:px-4";

/** Finds products from a photo. The photo is kept while the shopper looks at a product, so Back returns to the same results. */
export function ImageSearchPage() {
  useDocumentTitle("Image search");
  const { currency } = useCurrency();
  const qc = useQueryClient();
  const chosen = useQuery<Chosen>({ queryKey: PHOTO, queryFn: skipToken, staleTime: Infinity }).data;
  const [preview, setPreview] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [over, setOver] = useState(false);
  const library = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!chosen) return;
    const url = URL.createObjectURL(chosen.blob);
    setPreview(url);
    return () => { URL.revokeObjectURL(url); setPreview(null); };
  }, [chosen]);

  const found = useQuery({
    queryKey: ["image-search", "results", chosen?.id, currency],
    queryFn: chosen ? () => api<ImageSearchPayload>("/search/image", { method: "POST", file: chosen.blob }) : skipToken,
    staleTime: Infinity, // the same photo gives the same answer; asking again is the shopper's choice
    retry: false,
  });

  const take = async (file: File | undefined) => {
    if (!file) return;
    const wrong = photoProblem(file);
    setProblem(wrong);
    if (wrong) return;
    setOpening(true);
    try {
      qc.setQueryData<Chosen>(PHOTO, { id: Date.now(), blob: await shrinkPhoto(file) });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "That picture could not be opened. Try another one.");
    } finally {
      setOpening(false);
    }
  };
  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    void take(e.target.files?.[0]);
    e.target.value = ""; // choosing the same file again still counts
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void take(e.dataTransfer.files[0]);
  };
  const remove = () => { qc.removeQueries({ queryKey: ["image-search", "results"] }); void qc.resetQueries({ queryKey: PHOTO }); setProblem(null); };

  const items = found.data?.items ?? [];
  const choose = (
    <>
      <button type="button" disabled={opening} onClick={() => camera.current?.click()} className="flex items-center gap-2 rounded-pill bg-pink px-5 py-2.5 t-body font-semibold text-white disabled:opacity-60 lg:hidden"><Icon name="camera" size={18} />Take a photo</button>
      <button type="button" disabled={opening} onClick={() => library.current?.click()} className="rounded-pill border border-pink px-5 py-2.5 t-body font-semibold text-pink disabled:opacity-60 lg:bg-pink lg:text-white">{chosen ? "Use another photo" : "Choose a photo"}</button>
    </>
  );

  return (
    <div>
      <Section className="p-4 lg:p-6">
        <h1 className="t-display">Image search</h1>
        <p className="t-body mt-1 max-w-prose text-ink-600">Show us a product and we look for ones like it in the shop. We use your photo for this search only and do not keep it.</p>
        <input ref={library} type="file" accept={IMAGE_SEARCH_TYPES.join(",")} onChange={onPick} className="hidden" data-testid="photo-library" aria-label="Choose a photo" tabIndex={-1} />
        <input ref={camera} type="file" accept={IMAGE_SEARCH_TYPES.join(",")} capture="environment" onChange={onPick} className="hidden" data-testid="photo-camera" aria-label="Take a photo" tabIndex={-1} />
        <div
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}
          className={`mt-4 flex flex-col items-center gap-4 rounded-card border-2 border-dashed p-5 text-center sm:flex-row sm:text-left ${over ? "border-pink bg-pink-soft" : "border-hairline"}`}
        >
          {preview
            ? <img src={preview} alt="The photo you are searching with" className="h-40 w-40 shrink-0 rounded-card bg-surface-alt object-contain" />
            : <span className="flex h-24 w-24 shrink-0 items-center justify-center rounded-full bg-pink-soft text-pink"><Icon name="camera" size={40} /></span>}
          <div className="min-w-0">
            <p className="t-meta text-ink-600">{opening ? "Opening your photo…" : "JPG, PNG or WebP. It works best with one product, close up and in good light."}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
              {choose}
              {chosen ? <button type="button" onClick={remove} className="rounded-pill border border-hairline px-5 py-2.5 t-body font-semibold text-ink-600">Remove photo</button> : null}
            </div>
            {problem ? <p role="alert" className="t-body mt-3 font-semibold text-red-700">{problem}</p> : null}
          </div>
        </div>
      </Section>

      <div aria-live="polite">
        {!chosen ? null : found.isFetching ? (
          <>
            <p className="t-body px-3 py-3 text-ink-600 lg:px-4">Looking for products like yours…</p>
            <div className={GRID}>{Array.from({ length: 5 }, (_, i) => <SkeletonCard key={i} />)}</div>
          </>
        ) : found.isError ? <ErrorCard onRetry={() => void found.refetch()} message={found.error.message} /> : items.length === 0 ? (
          <Section><EmptyState title="We couldn't find matching products. Try another image." action={{ label: "Search by name", to: "/search" }} /></Section>
        ) : (
          <section aria-label="Products like your photo" data-testid="image-results">
            <div className="px-3 py-3 lg:px-4">
              <h2 className="t-title">{items.length === 1 ? "1 product looks like your photo" : `${items.length} products look like your photo`}</h2>
              <p className="t-meta text-ink-600">The closest is first. Read the product page before you buy: looking alike is not the same as being the same.</p>
            </div>
            <div className={GRID}>{items.map((p) => <ProductCard key={p.id} product={p} showShop />)}</div>
            <p className="t-body px-3 pb-6 pt-2 text-ink-600 lg:px-4">Not what you wanted? <Link to="/search" className="font-semibold text-pink">Search by name</Link></p>
          </section>
        )}
      </div>
    </div>
  );
}
