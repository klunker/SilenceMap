import React, { useEffect, useState } from 'react';

interface NoiseMeterProps {
  active: boolean;
  dbLevel: number;
}

export const NoiseMeter: React.FC<NoiseMeterProps> = ({ active, dbLevel }) => {
  // Smooth the visualization
  const [displayLevel, setDisplayLevel] = useState(30);

  useEffect(() => {
    if (active) {
      setDisplayLevel(prev => prev + (dbLevel - prev) * 0.2);
    } else {
      // When inactive, just show the static level without smoothing animation
      setDisplayLevel(dbLevel);
    }
  }, [dbLevel, active]);

  // Map 30-100dB to 0-100% height
  const percentage = Math.min(100, Math.max(0, ((displayLevel - 30) / 70) * 100));
  
  let colorClass = 'bg-emerald-500';
  if (displayLevel > 60) colorClass = 'bg-yellow-400';
  if (displayLevel > 80) colorClass = 'bg-red-500';

  return (
    <div className="flex flex-col items-center gap-2 p-4 bg-gray-800 rounded-xl border border-gray-700 shadow-lg">
      <div className="text-xs text-gray-400 uppercase tracking-wider font-semibold">Noise Level</div>
      <div className="flex items-end gap-1 h-24 w-32 justify-center">
        {[...Array(8)].map((_, i) => {
            // Create a wave effect based on index
            const threshold = i * 12.5;
            // If active, animate. If inactive, just show static bars up to the level
            const isActiveBar = active ? (percentage > threshold) : (percentage > threshold);
            
            // Only animate height if active
            const barHeight = isActiveBar 
                ? (active ? Math.max(20, percentage * (1 + Math.sin(i + Date.now() / 200) * 0.2)) : percentage) 
                : 10;
            
            return (
                <div 
                    key={i}
                    className={`w-2 rounded-t-sm transition-all duration-100 ${isActiveBar ? colorClass : 'bg-gray-700'}`}
                    style={{ height: `${isActiveBar ? barHeight : 10}%` }}
                />
            )
        })}
      </div>
      <div className="text-2xl font-mono font-bold text-white">
        {Math.round(displayLevel)} <span className="text-sm text-gray-500">dB</span>
      </div>
      <div className="text-xs text-center text-gray-400">
        {displayLevel < 50 ? 'Zen Zone 🍃' : displayLevel < 75 ? 'Urban Buzz 🏙️' : 'Noise Pollution ⚠️'}
      </div>
    </div>
  );
};