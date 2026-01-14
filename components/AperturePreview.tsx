

import React, { useRef, useEffect, useState } from 'react';
import { ApertureConfig, ApertureType, CameraConfig } from '../types';
import { drawAperture } from '../utils/physics';

interface AperturePreviewProps {
  aperture: ApertureConfig;
  camera: CameraConfig;
  onUpdateAperture?: (updates: Partial<ApertureConfig>) => void;
}

const AperturePreview: React.FC<AperturePreviewProps> = ({ 
    aperture, 
    camera, 
    onUpdateAperture
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [maskImgElement, setMaskImgElement] = useState<HTMLImageElement | null>(null);
  
  // Refs to track state inside the animation loop without triggering re-renders
  const isDrawingRef = useRef(false);
  const drawingBufferRef = useRef<{x: number, y: number}[]>([]);
  const apertureRef = useRef(aperture);
  const cameraRef = useRef(camera);
  const maskImgRef = useRef<HTMLImageElement | null>(null);

  // Sync refs with props
  useEffect(() => {
    apertureRef.current = aperture;
    cameraRef.current = camera;
    
    // Sync buffer only if not drawing (to avoid overwriting active stroke)
    if (!isDrawingRef.current) {
        if (aperture.customPath) {
            drawingBufferRef.current = [...aperture.customPath];
        } else {
            drawingBufferRef.current = [];
        }
    }
  }, [aperture, camera]);

  useEffect(() => {
      maskImgRef.current = maskImgElement;
  }, [maskImgElement]);

  // Load the mask image
  useEffect(() => {
      if (aperture.type === ApertureType.CUSTOM && aperture.maskImage) {
          const img = new Image();
          img.src = aperture.maskImage;
          img.onload = () => setMaskImgElement(img);
      } else {
          setMaskImgElement(null);
      }
  }, [aperture.type, aperture.maskImage]);

  // Helper to get drawing params
  const getDrawParams = (canvas: HTMLCanvasElement, ap: ApertureConfig) => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      const size = Math.min(width, height);
      
      let maxDimension = ap.diameter;
      
      if (ap.type === ApertureType.MULTI_DOT || ap.type === ApertureType.FIBONACCI || ap.type === ApertureType.RANDOM) {
           maxDimension = Math.max(ap.diameter, (ap.spread || 2.0) * 2.2);
      } else if (ap.type === ApertureType.FRACTAL || ap.type === ApertureType.SIERPINSKI_TRIANGLE) {
           maxDimension = (ap.spread || 10) * 1.5;
      } else if (ap.type === ApertureType.FREEFORM) {
           maxDimension = (ap.diameter || 10) * 1.2;
      } else if (ap.type === ApertureType.WAVES || ap.type === ApertureType.YIN_YANG) {
           const w = ap.diameter || 10;
           const h = ap.slitHeight || 2.0;
           maxDimension = Math.max(w, h) * 1.5;
      } else if (ap.type === ApertureType.SLIT || ap.type === ApertureType.CROSS || ap.type === ApertureType.ZIGZAG) {
           maxDimension = (ap.diameter || 5) * 1.3;
      } else if (ap.type === ApertureType.ANNULAR) {
           maxDimension = ap.diameter * 1.2;
      } else if (ap.type === ApertureType.DOT_SLIT) {
           const dist = ap.spread || 1.0;
           maxDimension = Math.max(ap.diameter, dist * 2.5);
      }
      
      const targetPx = size * 0.85; 
      const safeDimension = Math.max(0.1, maxDimension);
      const scale = targetPx / safeDimension;
      
      const radiusPx = (safeDimension * scale) / 2;
      return { width, height, scale, radiusPx, maxDimension };
  };

  // Animation Loop
  useEffect(() => {
    let animationFrameId: number;

    const render = () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        const currentAp = apertureRef.current;
        const currentCam = cameraRef.current;
        const currentMask = maskImgRef.current;

        // If drawing in freeform mode, override the path
        const renderAp = (isDrawingRef.current && currentAp.type === ApertureType.FREEFORM)
            ? { ...currentAp, customPath: drawingBufferRef.current }
            : currentAp;

        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        
        // Ensure canvas size matches display size
        if (canvas.width !== rect.width * dpr || canvas.height !== rect.height * dpr) {
            canvas.width = rect.width * dpr;
            canvas.height = rect.height * dpr;
        }
        
        ctx.resetTransform(); // Clear previous transforms
        ctx.scale(dpr, dpr);

        const centerX = rect.width / 2;
        const centerY = rect.height / 2;
        
        // Background
        ctx.fillStyle = '#18181b'; 
        ctx.fillRect(0, 0, rect.width, rect.height);
        
        // Crosshair
        ctx.strokeStyle = '#27272a';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, centerY); ctx.lineTo(rect.width, centerY);
        ctx.moveTo(centerX, 0); ctx.lineTo(centerX, rect.height);
        ctx.stroke();

        const { scale } = getDrawParams(canvas, renderAp);
        
        ctx.translate(centerX, centerY);
        
        if (renderAp.type === ApertureType.CUSTOM && currentMask) {
            const diameterPx = renderAp.diameter * scale;
            const radiusPx = diameterPx / 2;
            
            // Draw Mask Logic (Simplified for preview)
            ctx.save();
            ctx.rotate((renderAp.rotation || 0) * Math.PI / 180);
            
            ctx.shadowBlur = 15;
            ctx.shadowColor = 'rgba(14, 165, 233, 0.4)';
            ctx.drawImage(currentMask, -radiusPx, -radiusPx, diameterPx, diameterPx);
            ctx.shadowBlur = 0;
            
            ctx.restore();
        } else {
             ctx.shadowBlur = 15;
             ctx.shadowColor = 'rgba(14, 165, 233, 0.4)';
             drawAperture(ctx, scale, renderAp, currentCam.wavelength, currentCam.focalLength);
             ctx.shadowBlur = 0;
        }
        
        // UI Overlays
        ctx.resetTransform();
        ctx.scale(dpr, dpr);
        
        // Scale Bar
        const barWidthPx = 1.0 * scale; 
        ctx.fillStyle = '#71717a';
        ctx.fillRect(12, rect.height - 22, barWidthPx, 2);
        ctx.fillStyle = '#a1a1aa';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`1mm`, 12, rect.height - 28);
        
        if (renderAp.type === ApertureType.FREEFORM) {
            ctx.textAlign = 'right';
            ctx.fillStyle = isDrawingRef.current ? '#0ea5e9' : '#71717a';
            ctx.fillText(isDrawingRef.current ? "DRAWING..." : "DRAW: CLICK & DRAG", rect.width - 12, 20);
        } else if (renderAp.type === ApertureType.CUSTOM) {
            ctx.textAlign = 'right';
            ctx.fillStyle = '#71717a';
            ctx.fillText("CUSTOM IMPORT", rect.width - 12, 20);
        }

        animationFrameId = requestAnimationFrame(render);
    };

    render();

    return () => {
        cancelAnimationFrame(animationFrameId);
    };
  }, []); // Run effect once to start loop. Refs handle updates.

  // Input Handling
  const getNormalizedPoint = (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      
      // Use current refs to calculate coordinate space
      const ap = apertureRef.current;
      const { width, height, scale } = getDrawParams(canvas, ap);
      const radiusPx = (ap.diameter * scale) / 2;
      
      const nx = (x - width/2) / radiusPx;
      const ny = (y - height/2) / radiusPx;
      return {x: nx, y: ny};
  };

  const handleStart = (clientX: number, clientY: number) => {
      if (apertureRef.current.type !== ApertureType.FREEFORM || !onUpdateAperture) return;
      isDrawingRef.current = true;
      
      const pt = getNormalizedPoint(clientX, clientY);
      if (!pt) return;
      
      // If buffer is not empty, insert a Break (NaN) to separate strokes
      if (drawingBufferRef.current.length > 0) {
          const last = drawingBufferRef.current[drawingBufferRef.current.length - 1];
          // Check if last was already a break
          if (!isNaN(last.x)) {
               drawingBufferRef.current.push({x: NaN, y: NaN});
          }
      }
      
      // Push the start point
      drawingBufferRef.current.push(pt);
      
      // Push it AGAIN to ensure a single click draws a dot (moveTo + lineTo)
      drawingBufferRef.current.push(pt);
  };
  
  const handleMove = (clientX: number, clientY: number) => {
      if (!isDrawingRef.current) return;
      
      const pt = getNormalizedPoint(clientX, clientY);
      if (!pt) return;
      
      // Distance check to avoid adding too many points
      const last = drawingBufferRef.current[drawingBufferRef.current.length - 1];
      if (last && !isNaN(last.x)) {
          const dist = Math.sqrt((pt.x - last.x)**2 + (pt.y - last.y)**2);
          if (dist < 0.01) return; // Minimum travel threshold
      }
      
      drawingBufferRef.current.push(pt);
  };

  const handleEnd = () => {
      if (!isDrawingRef.current) return;
      isDrawingRef.current = false;
      // Commit changes to React State
      if (onUpdateAperture) {
          onUpdateAperture({ customPath: [...drawingBufferRef.current] });
      }
  };

  return (
    <div className="relative group">
        <canvas 
            ref={canvasRef} 
            onMouseDown={(e) => handleStart(e.clientX, e.clientY)}
            onMouseMove={(e) => handleMove(e.clientX, e.clientY)}
            onMouseUp={handleEnd}
            onMouseLeave={handleEnd}
            onTouchStart={(e) => { e.preventDefault(); handleStart(e.touches[0].clientX, e.touches[0].clientY); }}
            onTouchMove={(e) => { e.preventDefault(); handleMove(e.touches[0].clientX, e.touches[0].clientY); }}
            onTouchEnd={handleEnd}
            style={{ width: '100%', height: '300px' }}
            className={`block bg-[#18181b] touch-none ${aperture.type === ApertureType.FREEFORM ? 'cursor-crosshair' : 'cursor-default'}`}
        />
    </div>
  );
};

export default AperturePreview;
