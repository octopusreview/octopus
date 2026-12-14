"use client";

import NextLink from "next/link";
import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { useSignupSource } from "@/components/signup-source-provider";

type LinkProps = ComponentPropsWithoutRef<typeof NextLink>;

const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link(props, ref) {
  const source = useSignupSource();
  const href = source && props.href === "/login" ? `/login?src=${encodeURIComponent(source)}` : props.href;
  return <NextLink ref={ref} {...props} href={href} />;
});

export default Link;
