// Safe.tsx — 화면을 그리다 오류가 나도 앱이 꺼지지 않게 감싸요. 대신 '다시 불러오기'를 보여 줘요.
import { Component, type ReactNode } from 'react';
import { record } from '../ai/errors';

type Props = { fallback: (msg: string, reset: () => void) => ReactNode; children: ReactNode };
type State = { msg: string | null };

export class Safe extends Component<Props, State> {
  state: State = { msg: null };

  static getDerivedStateFromError(e: unknown): State {
    return { msg: e instanceof Error ? e.message : String(e) };
  }

  componentDidCatch(e: unknown) {
    record('render', e);
  }

  reset = () => this.setState({ msg: null });

  render() {
    return this.state.msg !== null ? this.props.fallback(this.state.msg, this.reset) : this.props.children;
  }
}
