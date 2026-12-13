import type { NextConfig } from "next";
import { imageRemotePatterns } from "./lib/image-hosts";

const nextConfig: NextConfig = {
  images: { remotePatterns: imageRemotePatterns },
};

export default nextConfig;
