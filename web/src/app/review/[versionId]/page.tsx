import { Review } from '@/components/Review';

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ versionId: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { versionId } = await params;
  const { token } = await searchParams;
  return <Review versionId={versionId} token={token ?? null} />;
}
