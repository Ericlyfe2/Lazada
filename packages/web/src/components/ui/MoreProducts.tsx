import { ProductFeed } from "./ProductFeed";

/** "Just for you" product grid shown at the foot of content pages. */
export function MoreProducts({ title = "More to love" }: { title?: string }) {
  return (
    <section className="mt-3 pb-16">
      <h2 className="t-title px-3 pb-2">{title}</h2>
      <ProductFeed params={{ sort: "sold" }} />
    </section>
  );
}
