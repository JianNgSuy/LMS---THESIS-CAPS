import { useState } from 'react'
import type { Asset } from '../lib/domain'
import './asset-photo.css'

type AssetPhotoProps = {
  asset: Pick<Asset, 'name' | 'photoDataUrl'>
  className?: string
}

export function AssetPhoto({ asset, className = '' }: AssetPhotoProps) {
  const [failedSource, setFailedSource] = useState<string>()
  const source = asset.photoDataUrl
  const showPhoto = Boolean(source && failedSource !== source)
  return (
    <div className={`asset-photo ${className}`} role={showPhoto ? undefined : 'img'} aria-label={showPhoto ? undefined : `${asset.name || 'Equipment'}: no photo uploaded`}>
      {showPhoto && <img src={source} alt={`${asset.name || 'Equipment'} photo`} onError={() => setFailedSource(source)} />}
    </div>
  )
}
