import { useState } from 'react';

export default function Counter({ start = 0 }) {
  const [count, setCount] = useState(start);

  return (
    <div>
      <span data-testid="count">{count}</span>
      <button type="button" onClick={() => setCount((c) => c + 1)}>
        Increment
      </button>
    </div>
  );
}
