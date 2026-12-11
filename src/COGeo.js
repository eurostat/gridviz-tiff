//@ts-check
'use strict'

import { Dataset } from 'gridviz'
import { fromUrl } from 'geotiff'
import { readTile } from './COGeoTileReader.js'

/**
 * A dataset composed of a COGeo file.
 * @see https://www.cogeo.org/
 *
 * @module dataset
 * @author Joseph Davies, Julien Gaffuri
 */
export class COGeo extends Dataset {
    /**
     * @param {import('gridviz').Map} map
     * @param {string} url
     * @param {number} resolution Initial resolution; the COG pixel size is used after loading.
     * @param {{
     *  preprocess?:function(object):boolean,
     *  bands?:number[],
     *  headers?:Record<string,string>,
     *  credentials?:RequestCredentials,
     *  maxRanges?:number,
     *  remoteOptions?:{headers?:Record<string,string>,credentials?:RequestCredentials,maxRanges?:number}
     * }} opts
     */
    constructor(map, url, resolution, opts = {}) {
        super(map, url, resolution, opts)
        // Keep transport settings separate from GridViz options such as preprocessing.
        this.remoteOptions = opts.remoteOptions || opts

        /** @type {number[]|undefined} */
        this.bands = opts.bands

        /** @type {string} */
        this.infoLoadingStatus = 'notLoaded'

        /** @type {string} */
        this.dataLoadingStatus = 'notLoaded'

        /** @type {Map<string, Array.<any>>} */
        this.tileCache = new Map()

        /** @type {Map<string, Promise<Array.<any>>>} */
        this.pendingTiles = new Map()

        /** @type {{xMin:number,xMax:number,yMin:number,yMax:number}|undefined} */
        this.pendingView = undefined
        // A new view invalidates work started by an older, superseded view.
        this.viewGeneration = 0

        this.getData()
    }

    /** @returns {this} */
    getData(extGeo = undefined) {
        // Remember the requested area if metadata loading is still in progress.
        if (extGeo) this.pendingView = extGeo

        // Metadata is loaded once; subsequent calls only request a view update.
        if (this.infoLoadingStatus === 'notLoaded') {
            this.infoLoadingStatus = 'loading'
            ;(async () => {
                try {
                    // GeoTIFF range requests need to avoid downloading the whole file.
                    const remoteOptions = {
                        allowFullFile: false,
                        ...(this.remoteOptions.headers ? { headers: this.remoteOptions.headers } : {}),
                        ...(this.remoteOptions.credentials
                            ? { credentials: this.remoteOptions.credentials }
                            : {}),
                        ...(Number.isInteger(this.remoteOptions.maxRanges)
                            ? { maxRanges: this.remoteOptions.maxRanges }
                            : {}),
                    }
                    const tiff = await fromUrl(this.url, remoteOptions)
                    console.log(`COGeo file ${this.url} opened successfully.`)

                    const imageCount = await tiff.getImageCount()
                    console.log(`COGeo file ${this.url} contains ${imageCount} image(s).`)

                    const image = await tiff.getImage()

                    console.log(`COGeo image size: ${image.getWidth()} x ${image.getHeight()}`)

                    //TODO
                    //check it is tiled
                    //const fd = image.fileDirectory
                    //console.log(fd)
                    //const isTiled = fd.TileWidth !== undefined
                    // false => striped TIFF, not a proper COG
                    //if (!isTiled) throw new Error('COGeo image must be tiled.')

                    //get tiling scheme and check tiles are square
                    const tileWidth  = image.getTileWidth()
                    const tileHeight = image.getTileHeight()
                    if(tileWidth != tileHeight) throw new Error(`COGeo image tiles must be square: ${tileWidth} x ${tileHeight}.`)
                    this.tileSize = tileWidth
                    const width = image.getWidth()
                    const height = image.getHeight()

                    this.tilesX = Math.ceil(width / tileWidth)
                    this.tilesY = Math.ceil(height / tileHeight)

                    console.log(`COGeo image tiles: ${this.tilesX} x ${this.tilesY} (${tileWidth} x ${tileHeight})`)

                    this.bbox = image.getBoundingBox()   // [minX, minY, maxX, maxY]
                    console.log(this.bbox)

                    const [originX, originY] = await image.getOrigin()
                    console.log(`COGeo origin: ${originX}, ${originY}`)

                    const [resolutionX, resolutionY] = image.getResolution()
                    validateRaster(resolutionX, resolutionY, image)
                    this.resolution = Math.abs(resolutionX)
                    console.log(this.resolution)

                    this.noData = image.getGDALNoData()
                    console.log(this.noData)


                    const bandCount = image.getSamplesPerPixel()
                    // Select all image bands unless the caller provides an explicit subset.
                    this.bands =
                        this.bands === undefined
                            ? Array.from({ length: bandCount }, (_, index) => index)
                            : this.bands
                    console.log(`COGeo bands: ${this.bands.join(', ')}`)

                    validateBands(this.bands, bandCount)
                    // GDAL metadata supplies descriptive names and per-band no-data values.
                    const metadata = this.bands.map((band) => image.getGDALMetadata(band))
                    const bandNames = metadata.map((bandMetadata, index) => {
                        const description = bandMetadata && bandMetadata.DESCRIPTION
                        return typeof description === 'string' && description.length
                            ? description
                            : `band${this.bands[index] + 1}`
                    })
                    validateBandNames(bandNames)

                    this.bandNames = bandNames
                    console.log(`COGeo band names: ${this.bandNames.join(', ')}`)

                    console.log('COGeo metadata loaded from ' + this.url)
                    this.infoLoadingStatus = 'loaded'

                    // Load an area that arrived while metadata was loading.
                    if (this.pendingView) this.loadView(this.pendingView)
                    if (this.map) this.map.redraw()
                } catch (error) {
                    if (error && error.name === 'AbortError') return
                    console.error('Could not load metadata from ' + this.url)
                    console.error(error)
                    this.infoLoadingStatus = 'failed'
                }
            })()
        } else if (this.infoLoadingStatus === 'loaded' && extGeo) {
            this.loadView(extGeo)
        }

        return this
    }

    /**
     * @param {{xMin:number,xMax:number,yMin:number,yMax:number}} extGeo
     * @returns {Promise<void>}
     */
    async loadView(extGeo) {




    }


    /** @param {{xMin:number,xMax:number,yMin:number,yMax:number}} extGeo */
    updateViewCache(extGeo) {
        //TODO based on tiles
    }
}



function validateBands(bands, sampleCount) {
    // Zero-based TIFF sample indexes must be valid and unambiguous.
    if (!Array.isArray(bands) || bands.length === 0)
        throw new Error('The bands option must be a non-empty array of zero-based sample indexes.')
    if (bands.some((band) => !Number.isInteger(band) || band < 0 || band >= sampleCount))
        throw new RangeError(`Band indexes must be integers between 0 and ${sampleCount - 1}.`)
    if (new Set(bands).size !== bands.length)
        throw new Error('The bands option must not contain duplicate indexes.')
}

function validateBandNames(bandNames) {
    // Names become GridViz cell properties, so they must be unique and cannot shadow coordinates.
    if (new Set(bandNames).size !== bandNames.length)
        throw new Error('COGeo band names must be unique to create cell properties.')
    if (bandNames.some((name) => name === 'x' || name === 'y'))
        throw new Error('COGeo band names cannot be "x" or "y", which are reserved for cell coordinates.')
}

function validateRaster(resolutionX, resolutionY, image) {
    // GridViz requires uniformly spaced, square pixels and rejects affine rotations.
    const cellWidth = Math.abs(resolutionX)
    const cellHeight = Math.abs(resolutionY)
    if (!Number.isFinite(cellWidth) || !Number.isFinite(cellHeight) || cellWidth <= 0 || cellHeight <= 0)
        throw new Error('COGeo pixel dimensions must be finite and greater than zero.')
    if (Math.abs(cellWidth - cellHeight) > Math.max(cellWidth, cellHeight) * 1e-9)
        throw new Error('GridViz requires square COGeo pixels.')
    const transformation = image.getFileDirectory().getValue('ModelTransformation')
    if (
        transformation &&
        (Math.abs(transformation[1]) > cellWidth * 1e-12 ||
            Math.abs(transformation[4]) > cellHeight * 1e-12)
    )
        throw new Error('Rotated COGeo images are not supported.')
}









/**
 * @param {any} image
 * @param {{xMin:number,xMax:number,yMin:number,yMax:number}} extGeo
 * @returns {[number,number,number,number]|undefined}
 */
function getClippedBoundingBox(image, extGeo) {
    // Intersect the requested view with the image footprint before converting to pixels.
    const bbox = image.getBoundingBox()
    if (!Array.isArray(bbox) || bbox.length !== 4) return undefined
    const xMin = Math.max(extGeo.xMin, bbox[0])
    const xMax = Math.min(extGeo.xMax, bbox[2])
    const yMin = Math.max(extGeo.yMin, bbox[1])
    const yMax = Math.min(extGeo.yMax, bbox[3])
    if (xMin >= xMax || yMin >= yMax) return undefined
    return [xMin, yMin, xMax, yMax]
}

