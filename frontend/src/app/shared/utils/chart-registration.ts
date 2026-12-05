import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  DoughnutController,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  RadarController,
  RadialLinearScale,
  Title,
  Tooltip,
} from 'chart.js';

let chartsRegistered = false;

export function registerAppCharts(): void {
  if (chartsRegistered) return;
  Chart.register(
    BarController,
    LineController,
    DoughnutController,
    RadarController,
    BarElement,
    LineElement,
    PointElement,
    ArcElement,
    CategoryScale,
    LinearScale,
    RadialLinearScale,
    Filler,
    Legend,
    Tooltip,
    Title,
  );
  chartsRegistered = true;
}
