import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PendingReview } from "@lazaada/shared";
import { api } from "../../lib/api";
import { noPhoto } from "../../lib/imageFallback";
import { useMyReviews } from "../../lib/mine";
import { Icon } from "../../components/ui/Icon";
import { RatingStars } from "../../components/ui/RatingStars";
import { EmptyState, ErrorCard, Section } from "../../components/ui/States";
import { useToast } from "../../components/ui/Toast";

const WORDS = ["Bad", "Poor", "OK", "Good", "Very good"] as const;

/** Delivered products waiting for a review, then the ones already written. */
export function ReviewsPanel() {
  const q = useMyReviews();
  if (q.isError) return <ErrorCard onRetry={() => void q.refetch()} message="Couldn't load your reviews." />;
  if (!q.data) return <div className="p-2" aria-hidden="true"><div className="skeleton h-28 rounded-card" /></div>;
  const { pending, written } = q.data;
  return (
    <>
      {pending.length === 0 ? (
        <EmptyState title={written.length > 0 ? "You have reviewed everything that was delivered." : "Nothing to review yet."} body="A product can be reviewed once its parcel is delivered." action={{ label: "See my orders", to: "/orders" }} />
      ) : (
        <ul className="grid gap-2 p-2 lg:grid-cols-2" aria-label="Waiting for your review">{pending.map((p) => <ReviewForm key={p.productId} item={p} />)}</ul>
      )}
      {written.length > 0 ? (
        <Section className="p-3">
          <h2 className="t-title">Your reviews</h2>
          <ul className="divide-y divide-hairline" aria-label="Your reviews">
            {written.map((r) => (
              <li key={r.id} className="flex gap-3 py-3">
                {r.imageUrl ? <img src={r.imageUrl} alt="" loading="lazy" onError={noPhoto} className="h-14 w-14 shrink-0 rounded-badge bg-surface-alt object-cover" /> : null}
                <div className="min-w-0">
                  <p className="t-body line-clamp-1 font-semibold">{r.slug ? <Link to={`/p/${r.slug}`} className="hover:underline">{r.title}</Link> : r.title}</p>
                  <RatingStars rating={r.rating} />
                  <p className="t-body break-words">{r.body}</p>
                  <p className="t-meta text-ink-600">{new Date(r.createdAt).toLocaleDateString()}</p>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

function ReviewForm({ item }: { item: PendingReview }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => api("/reviews", { method: "POST", body: { productId: item.productId, rating, body } }),
    onSuccess: () => {
      toast("Your review is on the product page.", "success");
      void qc.invalidateQueries({ queryKey: ["product"] });
    },
    onError: (e) => setProblem(e.message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["reviews"] }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (rating === 0) return setProblem("Choose how many stars.");
    if (!body.trim()) return setProblem("Write a few words about it.");
    setProblem(null);
    send.mutate();
  };
  return (
    <li className="rounded-card bg-surface p-3" data-testid="to-review">
      <div className="flex gap-3">
        {item.imageUrl ? <img src={item.imageUrl} alt="" loading="lazy" onError={noPhoto} className="h-16 w-16 shrink-0 rounded-badge bg-surface-alt object-cover" /> : null}
        <div className="min-w-0">
          <Link to={`/p/${item.slug}`} className="t-body line-clamp-2 font-semibold hover:underline">{item.title}</Link>
          <p className="t-meta text-ink-600">Ordered {new Date(item.orderedAt).toLocaleDateString()}</p>
        </div>
      </div>
      <form onSubmit={submit} className="mt-2 space-y-2" aria-label={`Review ${item.title}`}>
        <fieldset className="m-0 flex items-center border-0 p-0">
          <legend className="sr-only">Your rating</legend>
          {WORDS.map((word, i) => (
            <label key={word} className={`relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-badge has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-pink ${i < rating ? "text-accent-yellow" : "text-ink-400"}`}>
              <input type="radio" name={`rating-${item.productId}`} checked={rating === i + 1} onChange={() => setRating(i + 1)} aria-label={`${i + 1} ${i === 0 ? "star" : "stars"}, ${word.toLowerCase()}`} className="sr-only" />
              <Icon name="star" size={24} filled={i < rating} />
            </label>
          ))}
          <span className="t-meta ml-1 text-ink-600" aria-hidden="true">{rating ? WORDS[rating - 1] : ""}</span>
        </fieldset>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} rows={3} aria-label="Your review" placeholder="What is it like to use?" className="w-full rounded-badge border border-hairline bg-surface px-2 py-2 t-body" />
        {problem ? <p role="alert" className="t-meta text-mall">{problem}</p> : null}
        <button type="submit" disabled={send.isPending} className="rounded-pill bg-pink px-5 py-2 t-body font-semibold text-white disabled:opacity-60">{send.isPending ? "Sending…" : "Send review"}</button>
      </form>
    </li>
  );
}
