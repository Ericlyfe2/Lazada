/**
 * Where the two floating buttons sit: customer support, and "Back to top" above it. Both stay clear of the phone's tab bar
 * and of a bar that a page fixes to the bottom itself: Checkout in the cart, Buy Now on a product, "Log in now" on Home.
 */
export function floatingSpots(pathname: string): { support: string; toTop: string } {
  // the cart keeps its bar on every screen; the other two drop theirs on a wide one, or keep it away from the corner
  if (pathname === "/cart") return { support: "bottom-32 md:bottom-24", toTop: "bottom-48 md:bottom-40" };
  if (pathname === "/" || pathname.startsWith("/p/")) return { support: "bottom-32 md:bottom-6", toTop: "bottom-48 md:bottom-24" };
  return { support: "bottom-20 md:bottom-6", toTop: "bottom-36 md:bottom-24" };
}
