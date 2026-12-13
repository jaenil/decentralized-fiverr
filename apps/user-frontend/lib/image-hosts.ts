const defaultImageHosts =
  "d3bjd59ge2rr0k.cloudfront.net,decentralized-fiverr-jp.s3.ap-south-1.amazonaws.com";
const hostnameLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const imageHosts: string[] = (
  process.env.NEXT_PUBLIC_IMAGE_HOSTS ?? defaultImageHosts
)
  .split(",")
  .map((hostname) => hostname.trim().toLowerCase())
  .filter(
    (hostname) =>
      hostname.length <= 253 &&
      hostname.split(".").every((label) => hostnameLabel.test(label)),
  );

export const imageRemotePatterns = imageHosts.map((hostname) => ({
  protocol: "https" as const,
  hostname,
  port: "",
  pathname: "/**",
}));

export function isAllowedImageUrl(source: string): boolean {
  try {
    const url = new URL(source);
    return (
      url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      imageHosts.includes(url.hostname)
    );
  } catch {
    return false;
  }
}
