import { EmptyState } from "../../components/ui/States";

export function MessagesPage() {
  return (
    <div>
      <header className="bg-surface px-3 py-3"><h1 className="t-display">Messages</h1></header>
      <EmptyState title="Chat with sellers isn't available yet." action={{ label: "Keep shopping", to: "/" }} />
    </div>
  );
}
export function NotFoundPage() {
  return <EmptyState title="We couldn't find that page." action={{ label: "Go home", to: "/" }} />;
}
