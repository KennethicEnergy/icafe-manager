import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../api';
import { ErrorText, Modal } from './ui';

/** QR code for the counter: customers scan it on the shop Wi-Fi and make their own account. */
export function SignUpLink({ shopName, onClose }: { shopName: string; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [image, setImage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ url: string }>('/api/signup-link')
      .then(async (r) => {
        setUrl(r.url);
        setImage(await QRCode.toDataURL(r.url, { width: 640, margin: 2 }));
      })
      .catch((e) => setError(e.message));
  }, []);

  return (
    <Modal title="Customer sign-up" onClose={onClose}>
      <div className="space-y-3 text-center">
        {image && <img src={image} alt={`QR code for ${url}`} className="mx-auto w-64 rounded-lg" />}
        <p className="font-mono text-sm break-all">{url}</p>
        <p className="text-sm text-zinc-600">The customer's phone must be on the shop Wi-Fi.</p>
        <ErrorText>{error}</ErrorText>
        {image && (
          <a href={image} download={`${shopName.replace(/[^A-Za-z0-9]+/g, '-')}-sign-up.png`} className="ct-btn ct-secondary inline-flex px-3 py-2 text-sm font-medium">
            Save QR to print
          </a>
        )}
      </div>
    </Modal>
  );
}
