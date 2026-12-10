type Props = {
  message: string;
  onRetry: () => void;
};

export function ErrorBanner({ message, onRetry }: Props) {
  return (
    <div className="error-banner" role="alert">
      <div>
        <strong>Could not load data.</strong> <span>{message}</span>
      </div>
      <button className="button" type="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
