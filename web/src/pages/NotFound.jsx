import { Link } from 'react-router-dom';
import { EmptyState } from '../components/ui.jsx';

export default function NotFound() {
  return (
    <main id="main" className="container">
      <EmptyState title="That page went for a duck" icon="🦆" action={<Link className="btn btn-primary" to="/">Back to matches</Link>}>
        We couldn't find what you were looking for.
      </EmptyState>
    </main>
  );
}
