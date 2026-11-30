import { MinimalAuthPage } from './minimal-auth-page';

export default function DemoOne() {
  return <MinimalAuthPage onGoogle={() => undefined} onEmail={() => undefined} />;
}
