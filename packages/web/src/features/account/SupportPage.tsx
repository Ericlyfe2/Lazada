/** The Customer Support Centre: three ways to reach us, the customer's conversations, and alert settings. */
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { Section } from "../../components/ui/States";
import { AlertSettings, ContactOptions } from "../../components/support/ContactOptions";
import { SupportChat, useSupportConfig } from "../../components/support/SupportChat";
import { useDocumentTitle } from "../../lib/useDocumentTitle";

export function SupportPage() {
  const [sp] = useSearchParams();
  const cfg = useSupportConfig().data;
  useDocumentTitle("Customer support");
  const initial = sp.get("c");
  const order = sp.get("order");
  const about = sp.get("about")?.slice(0, 100) || null;
  const scrollToChat = () => document.getElementById("support-chat")?.scrollIntoView({ behavior: "smooth", block: "start" });
  // Arriving from a product's Chat button: go straight to the form, already about that item.
  useEffect(() => { if (about) document.getElementById("support-chat")?.scrollIntoView({ block: "start" }); }, [about]);
  return (
    <div className="mx-auto max-w-3xl space-y-2 pb-24">
      <Section>
        <div className="space-y-3 p-3">
          <h1 className="t-display">Customer support</h1>
          <ContactOptions cfg={cfg} onChat={scrollToChat} />
          {cfg ? <p className="t-meta text-ink-600">{cfg.availability.responseTime}</p> : null}
        </div>
      </Section>
      <Section>
        <div id="support-chat" className="flex min-h-[28rem] flex-col p-3">
          <h2 className="mb-2 t-title">Chat with support</h2>
          <div className="min-h-0 flex-1"><SupportChat initial={initial} orderId={order} about={about} startNew={Boolean(order || about) && !initial} /></div>
        </div>
      </Section>
      <Section>
        <div className="space-y-2 p-3">
          <h2 className="t-title">Alerts</h2>
          <AlertSettings cfg={cfg} />
        </div>
      </Section>
    </div>
  );
}
