import { lazy, Suspense, useEffect } from 'react';
import { Routes, Route, useLocation } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute';
import BottomNav from './components/BottomNav';
import Login from './pages/Login';
import Scan from './pages/Scan';
import { reloadIfUpdated } from './lib/appUpdate';
// Scan is the start page and loads with the app. Every other page (Analytics
// pulls in the whole charting library) is fetched only when it is opened, so
// the app starts faster. Review is prefetched as soon as the app is idle,
// because it opens right after a scan.
const loadReview = () => import('./pages/Review');
const Review = lazy(loadReview);
const History = lazy(() => import('./pages/History'));
const ReceiptDetail = lazy(() => import('./pages/ReceiptDetail'));
const Analytics = lazy(() => import('./pages/Analytics'));
const ManualEntry = lazy(() => import('./pages/ManualEntry'));
const Settings = lazy(() => import('./pages/Settings'));
const ImportStatement = lazy(() => import('./pages/ImportStatement'));

if (typeof window !== 'undefined') {
  const idle = window.requestIdleCallback || (cb => setTimeout(cb, 1500));
  idle(() => { loadReview().catch(() => {}); });
}

function PageFallback() {
  return <div className="loading-screen"><div className="loading-spinner" /></div>;
}

const NO_NAV_PATHS = ['/login', '/review', '/manual', '/import'];

export default function App() {
  const location = useLocation();
  const showNav = !NO_NAV_PATHS.includes(location.pathname);
  // e.g. an update arrived during Review: switch to it once the receipt is saved
  useEffect(() => { reloadIfUpdated(); }, [location.pathname]);

  return (
    <>
      <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/" element={<Scan />} />
          <Route path="/review" element={<Review />} />
          <Route path="/history" element={<History />} />
          <Route path="/receipt/:id" element={<ReceiptDetail />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/manual" element={<ManualEntry />} />
          <Route path="/import" element={<ImportStatement />} />
          <Route path="/settings" element={<Settings />} />
        </Route>
      </Routes>
      </Suspense>
      {showNav && <BottomNav />}
    </>
  );
}
