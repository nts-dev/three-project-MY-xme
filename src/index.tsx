import ReactDOM from 'react-dom/client';
import './index.css';
import App from "./App";
import SocketController from "./socketControler";
import { Provider } from 'react-redux'
import store from "./store/store";
import {DndProvider} from "react-dnd";
import { HTML5Backend } from 'react-dnd-html5-backend';
import { installThreeMaterialOnBuildCompat } from "./threejs/compat/threeMaterialOnBuild";

installThreeMaterialOnBuildCompat();

// File cache (public/file-cache-sw.js): models, textures and the build's files kept on the device
// after the first visit (browser and the Android app). Production only (the dev server's files change).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./file-cache-sw.js").catch(() => {});
    });
}

const root = ReactDOM.createRoot(
    document.getElementById('root') as HTMLElement
);

const dndProps: any = {
    backend: HTML5Backend,
    children: (
        <Provider store={store}>
            <SocketController />
            <App />
        </Provider>
    ),
};

root.render(<DndProvider {...dndProps} />);

