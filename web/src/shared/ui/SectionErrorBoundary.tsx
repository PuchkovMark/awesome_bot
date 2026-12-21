import { Component, type ReactNode } from 'react';
import { CabinetErrorPage } from './CabinetErrorPage';

interface Props {
  section: string;
  children: ReactNode;
  navigation?: ReactNode;
  resetKey?: string;
}
export class SectionErrorBoundary extends Component<Props> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey)
      this.setState({ failed: false });
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <CabinetErrorPage section={this.props.section} retry={() => this.setState({ failed: false })}>
        {this.props.navigation}
      </CabinetErrorPage>
    );
  }
}
