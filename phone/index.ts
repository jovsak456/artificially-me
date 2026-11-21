import { registerRootComponent } from 'expo';

// Registers the background geofence task. Must load before the UI so the OS
// can wake the app straight into the task when you cross a geofence.
import './src/geofence';

import App from './App';

registerRootComponent(App);
