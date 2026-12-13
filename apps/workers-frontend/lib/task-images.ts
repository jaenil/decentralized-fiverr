const legacyBucketHost = "decentralized-fiverr-jp.s3.ap-south-1.amazonaws.com";
const legacyCdnHost =
  process.env.NEXT_PUBLIC_CDN_HOSTNAME?.trim().toLowerCase();
const defaultImageHosts = `d3bjd59ge2rr0k.cloudfront.net,${legacyBucketHost}`;
const imageHosts = (process.env.NEXT_PUBLIC_IMAGE_HOSTS ?? defaultImageHosts)
  .split(",")
  .map((hostname) => hostname.trim().toLowerCase())
  .filter(Boolean);

export const taskImagePatterns = imageHosts.map((hostname) => ({
  protocol: "https" as const,
  hostname,
  port: "",
  pathname: "/**",
}));

export function taskImageSource(source: string): string | null {
  try {
    const url = new URL(source);
    if (url.protocol !== "https:" || url.port || url.username || url.password)
      return null;
    if (
      url.hostname === legacyBucketHost &&
      legacyCdnHost &&
      imageHosts.includes(legacyCdnHost)
    )
      return `https://${legacyCdnHost}${url.pathname}`;
    return imageHosts.includes(url.hostname) ? source : null;
  } catch {
    return null;
  }
}
