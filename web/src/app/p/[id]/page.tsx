import { ProjectView } from '@/components/ProjectView';

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { id } = await params;
  const { token } = await searchParams;
  return <ProjectView projectId={id} token={token ?? null} />;
}
