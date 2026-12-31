"use client";

import { useEffect, useRef } from "react";
import { initialiseShopperHomepage } from "@/lib/shopper-homepage.mjs";

export default function ShopperHomepage({ body, css }) {
  const rootRef = useRef(null);

  useEffect(() => {
    // The fallback :target styles and the JS enhancement flag share this root.
    const teaser = rootRef.current?.querySelector("[data-shopper-home]");
    return initialiseShopperHomepage(teaser);
  }, [body]);

  // Both strings come from the authored homepage renderer, never request data.
  // React attaches the same local interactions used by the frozen document.
  return (
    <>
      <style>{css}</style>
      <div ref={rootRef} dangerouslySetInnerHTML={{ __html: body }} />
    </>
  );
}
