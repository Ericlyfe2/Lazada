import { startFakeNeonAuth } from "../../../scripts/fake-neon-auth.mjs";

export default async function () {
  const server = await startFakeNeonAuth();
  return () => void server.close();
}
