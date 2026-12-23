import { EmptyState } from "../../components/ui/States";

export function NotFoundPage() {
  return <EmptyState title="We couldn't find that page." action={{ label: "Go home", to: "/" }} />;
}
