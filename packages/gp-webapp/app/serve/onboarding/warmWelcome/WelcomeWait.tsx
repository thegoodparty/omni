import './warmWelcome.css'

// What shows while the welcome loads: its own background and nothing on it
// (Olly Farshi, Dec 9: no spinner). It is the frame the welcome opens with,
// so the first screen's entrance starts from here and nothing swaps.
export const WelcomeWait = (): React.JSX.Element => (
  <div className="ww">
    <div
      className="wait"
      role="status"
      aria-label="Loading"
      data-testid="welcome-wait"
    />
  </div>
)
