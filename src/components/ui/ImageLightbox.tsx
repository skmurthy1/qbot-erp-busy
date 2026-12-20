import { Button } from './Button';
import { Dialog } from './Dialog';

export interface LightboxImage {
  src: string;
  name: string;
}

export function ImageLightbox({
  image,
  onClose,
}: {
  image: LightboxImage | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={Boolean(image)}
      onClose={onClose}
      title={image?.name ?? 'Screenshot'}
      description="Screenshot attached to the ticket"
      size="xl"
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      {image ? (
        <div className="flex justify-center rounded-sm bg-muted/40 p-3">
          <img
            src={image.src}
            alt={image.name}
            data-lightbox-image
            className="max-h-[68vh] w-auto max-w-full object-contain"
          />
        </div>
      ) : null}
    </Dialog>
  );
}
